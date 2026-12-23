import { type ReactNode, useEffect, useId, useMemo, useState } from "react";
import { buildReview, formatReview, type ReviewItem, type ReviewRecord, signReview } from "@bisquejs/cli/review";
import { type Contract, type ContractManifest, sharedFieldKeys } from "@bisquejs/contract";
import { memoryExecutor } from "@bisquejs/ir";
import { ArtifactBody, BisqueProvider, memoryArtifactStore } from "@bisquejs/react";
import { describeDraft, type Draft, validateDraft } from "@bisquejs/spec";
import { PRODUCT } from "@bisquejs/core";
import { useAccount } from "../account";
import { CopyButton } from "../Copy";
import { Link } from "../router";
import { type Rows, sampleDates } from "./data";
import type { ContractModel } from "./model";
import { autoTitle, COMPONENTS, type Component, contextFilter, defaultView, filterChoices, groupChoices, measureChoices, presetsFor, toDraft, type ViewModel } from "./view";

const identity = { tenant: "playground", user: "you", role: "member", locale: "en" };
const theme = { accent: "#1a3fb8", surface: "#ffffff", ink: "#15191e", radius: "4px", font: "sans" };
const palette = ["#1a3fb8", "#b8623c", "#1f7a6e", "#a8820f", "#7a3e76", "#56606b"];

function Pick<T extends string>({
  label,
  value,
  choices,
  onChange,
  hint,
}: {
  label: string;
  value: T;
  choices: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
  hint?: string;
}) {
  const id = useId();
  return (
    <div className="cf-field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value as T)} aria-describedby={hint ? `${id}-hint` : undefined}>
        {choices.map((c) => (
          <option key={c.value} value={c.value}>
            {c.label}
          </option>
        ))}
      </select>
      {hint && (
        <p id={`${id}-hint`} className="cf-hint">
          {hint}
        </p>
      )}
    </div>
  );
}

function Toggle({
  value,
  onChange,
  options,
  label,
  light,
}: {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  label: string;
  light?: boolean;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a pair of toggle buttons, not a form.
    <div className={light ? "wt-tabs" : "demo-tabs"} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Callout({ children, tone = "info" }: { children: ReactNode; tone?: "info" | "good" | "bad" }) {
  return <div className={`wt-callout wt-${tone}`}>{children}</div>;
}

// ── Step 2: the data ─────────────────────────────────────────────────────

const cell = (v: unknown) => (v === null || v === undefined ? "—" : typeof v === "boolean" ? (v ? "yes" : "no") : String(v));

export function DataStep({ model, manifest, rows }: { model: ContractModel; manifest: ContractManifest; rows: Rows }) {
  const shared = new Set(sharedFieldKeys(manifest));
  const total = Object.values(rows).reduce((n, r) => n + r.length, 0);
  const [open, setOpen] = useState(model.resources[0]?.name ?? "");
  const r = model.resources.find((x) => x.name === open) ?? model.resources[0];
  const list = r ? (rows[r.name] ?? []) : [];
  const columns = r ? ["id", ...r.fields.map((f) => f.name)] : [];
  return (
    <div className="wt-body">
      <Callout>
        <strong>{total} made-up records are in this page, standing in for the ones your app already holds in the browser.</strong> Views run on these, here. None of them is sent to
        the conductor or the model. The only values that leave are the ones you marked “model may see values”, so a user can say “Alder” and be understood.
      </Callout>
      <Toggle
        light
        label="Choose a resource"
        value={r?.name ?? ""}
        onChange={setOpen}
        options={model.resources.map((x) => ({ value: x.name, label: `${x.label.trim() || x.name} · ${rows[x.name]?.length ?? 0}` }))}
      />
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, so the keyboard has to be able to reach it. */}
      <section className="wt-table" tabIndex={0} aria-label={`${r?.label || r?.name} records`}>
        <table>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c} scope="col">
                  {c}
                  {shared.has(`${r?.name}.${c}`) && <span className="wt-shared">model may see</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {list.slice(0, 12).map((row) => (
              <tr key={String(row.id)}>
                {columns.map((c) => (
                  <td key={c}>{cell(row[c])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      {list.length > 12 && <p className="wt-muted">And {list.length - 12} more.</p>}
    </div>
  );
}

// ── Step 3: asking for a view ────────────────────────────────────────────

export function AskStep({ model, contract, manifest, rows, hash }: { model: ContractModel; contract: Contract; manifest: ContractManifest; rows: Rows; hash: string }) {
  const presets = useMemo(() => presetsFor(model), [model]);
  const [view, setView] = useState<ViewModel>(() => presets[0] ?? defaultView(model));
  const [tab, setTab] = useState("sent");
  const dates = useMemo(() => sampleDates(), []);
  const set = (change: Partial<ViewModel>) => setView((v) => ({ ...v, ...change }));

  // A contract edit can remove what the view used; fall back to something that exists.
  const groups = groupChoices(model, view.resource);
  const measures = measureChoices(model, view.resource);
  const repaired: ViewModel = {
    ...view,
    resource: model.resources.some((r) => r.name === view.resource) ? view.resource : (model.resources[0]?.name ?? ""),
    groupBy: groups.some((g) => g.value === view.groupBy) ? view.groupBy : (groups[0]?.value ?? ""),
    splitBy: groups.some((g) => g.value === view.splitBy) ? view.splitBy : "",
    measure: measures.some((m) => m.value === view.measure) ? view.measure : "count",
    slot: model.slots.some((s) => s.name === view.slot) ? view.slot : (model.slots[0]?.name ?? ""),
  };
  // Compared by value: a new object on every render would re-run the preview's query every render.
  const fixedKey = JSON.stringify(repaired);
  // biome-ignore lint/correctness/useExhaustiveDependencies: fixedKey is repaired's value.
  const fixed = useMemo(() => repaired, [fixedKey]);
  const ctxKey = contextFilter(model, fixed);
  const filters = filterChoices(model, fixed.resource);
  const draft = useMemo(() => toDraft(model, fixed), [model, fixed]);
  const checked = useMemo(() => validateDraft(draft, manifest, { role: identity.role }), [draft, manifest]);
  const context = useMemo(() => (ctxKey ? { [ctxKey]: dates.month } : {}), [ctxKey, dates]);
  const description = useMemo(() => (checked.draft ? describeDraft(checked.draft, manifest, { locale: "en", context }) : null), [checked, manifest, context]);
  const sharedValues = useMemo(
    () =>
      Object.fromEntries(
        sharedFieldKeys(manifest).map((key) => {
          const [res, field] = key.split(".");
          return [key, [...new Set((rows[res] ?? []).map((r) => r[field]))]];
        }),
      ),
    [manifest, rows],
  );
  const slot = model.slots.find((s) => s.name === fixed.slot);
  const request = {
    prompt: fixed.prompt || autoTitle(model, fixed),
    context: { page: "/", slot: fixed.slot, locale: "en", values: Object.fromEntries((slot?.context ?? []).map((c) => [c, c === ctxKey ? dates.month : "…"])) },
    contract: { app: manifest.app, version: manifest.version, hash },
    history: [],
    sharedValues,
  };
  const executor = useMemo(() => memoryExecutor(() => rows as never), [rows]);
  const artifacts = useMemo(() => memoryArtifactStore(), []);
  const needsSplit = fixed.component === "sankey";

  return (
    <div className="wt-body">
      <div className="wt-ask">
        <div className="wt-ask-form">
          <h3 className="wt-h">A user asks</h3>
          {presets.length > 0 && (
            // biome-ignore lint/a11y/useSemanticElements: these buttons aren't a form, and a fieldset's legend can't sit in the row with them.
            <div className="demo-prompts wt-presets" role="group" aria-label="Example requests">
              {presets.map((p) => (
                <button type="button" key={p.prompt} className="demo-prompt" aria-pressed={p.prompt === view.prompt} onClick={() => setView(p)}>
                  {p.prompt}
                </button>
              ))}
            </div>
          )}
          <div className="cf-field">
            <label htmlFor="wt-prompt">Their request</label>
            <input id="wt-prompt" value={view.prompt} placeholder={autoTitle(model, fixed)} onChange={(e) => set({ prompt: e.target.value })} />
          </div>

          <h3 className="wt-h">
            The model answers with <span className="wt-muted wt-h-note">(you play the model here)</span>
          </h3>
          <div className="cf-grid">
            <Pick<Component>
              label="Draw it as"
              value={fixed.component}
              choices={COMPONENTS}
              onChange={(v) => set({ component: v, ...(v === "sankey" && !fixed.splitBy ? { splitBy: groups.find((g) => g.value !== fixed.groupBy)?.value ?? "" } : {}) })}
            />
            <Pick
              label="From"
              value={fixed.resource}
              choices={model.resources.map((r) => ({ value: r.name, label: r.label.trim() || r.name }))}
              onChange={(v) => set({ resource: v, groupBy: groupChoices(model, v)[0]?.value ?? "", splitBy: "", measure: "count", filterField: "", filterValue: "" })}
            />
            <Pick label="Measure" value={fixed.measure} choices={measures} onChange={(v) => set({ measure: v })} />
            {fixed.component !== "kpi" && (
              <Pick
                label={needsSplit ? "From each" : "Grouped by"}
                value={fixed.groupBy}
                choices={groups.length ? groups : [{ value: "", label: "Nothing to group by" }]}
                onChange={(v) => set({ groupBy: v })}
              />
            )}
            {fixed.component !== "kpi" && (
              <Pick
                label={needsSplit ? "To each" : fixed.component === "table" ? "Then by" : "Split by"}
                value={fixed.splitBy}
                choices={[...(needsSplit ? [] : [{ value: "", label: "Nothing" }]), ...groups.filter((g) => g.value !== fixed.groupBy)]}
                onChange={(v) => set({ splitBy: v })}
              />
            )}
            {filters.length > 0 && (
              <Pick
                label="Only where"
                value={fixed.filterField ? `${fixed.filterField}=${fixed.filterValue}` : ""}
                choices={[{ value: "", label: "Everything" }, ...filters.flatMap((f) => f.options.map((o) => ({ value: `${f.value}=${o}`, label: `${f.label} is ${o}` })))]}
                onChange={(v) => {
                  const [field, ...rest] = v.split("=");
                  set({ filterField: field, filterValue: rest.join("=") });
                }}
              />
            )}
            {fixed.component !== "kpi" && (
              <div className="cf-field cf-narrow">
                <label htmlFor="wt-limit">At most</label>
                <input id="wt-limit" type="number" min={1} max={200} value={fixed.limit} onChange={(e) => set({ limit: e.target.valueAsNumber || 1 })} />
              </div>
            )}
            {model.slots.length > 1 && (
              <Pick label="Placed" value={fixed.slot} choices={model.slots.map((s) => ({ value: s.name, label: s.label.trim() || s.name }))} onChange={(v) => set({ slot: v })} />
            )}
          </div>
          {ctxKey && (
            <div className="cf-check">
              <input id="wt-ctx" type="checkbox" checked={fixed.useContext} onChange={(e) => set({ useContext: e.target.checked })} />
              <label htmlFor="wt-ctx">
                Only {ctxKey} = the page's {ctxKey}
              </label>
              <p className="cf-hint">
                The spec says “the page's {ctxKey}”. Your app fills in {dates.month} when it runs, so the model never learns which {ctxKey} the user is on.
              </p>
            </div>
          )}
        </div>

        <BisqueProvider config={contract} executor={executor} store={artifacts} identity={identity} theme={theme} palette={palette} page="/" today={dates.today}>
          <div className="wt-result">
            <div className="wt-check" data-ok={checked.ok}>
              {checked.ok ? (
                <span>✓ Your app's validator accepts this spec for a {identity.role}.</span>
              ) : (
                <>
                  <span>✗ Your app's validator refuses this spec, so it never renders:</span>
                  <ul>
                    {checked.problems.map((p) => (
                      <li key={`${p.path}:${p.message}`}>
                        <code>{p.path || "spec"}</code> {p.message}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
            {checked.draft && (
              <div className="wt-view">
                <h3 className="demo-title">{checked.draft.body.title.en}</h3>
                <div className="demo-chart">
                  <ArtifactBody key={JSON.stringify(checked.draft)} draft={checked.draft as Draft} artifactId={null} context={context} />
                </div>
              </div>
            )}
            {description && (
              <div className="demo-describe">
                <p className="eyebrow">What the user is told, written by your app's code</p>
                <p>{description.lines.join(" ")}</p>
                <dl>
                  <div>
                    <dt>Reads</dt>
                    <dd>{description.reads.join(", ")}</dd>
                  </div>
                  <div>
                    <dt>Changes</dt>
                    <dd>{description.changes.join(", ") || "nothing"}</dd>
                  </div>
                </dl>
              </div>
            )}
          </div>
        </BisqueProvider>
      </div>

      <section className="wt-wire" aria-label="What crosses the contract">
        <header className="demo-side-head">
          <span className="eyebrow">What crosses the contract</span>
          <Toggle
            label="Choose a direction"
            value={tab}
            onChange={setTab}
            options={[
              { value: "sent", label: "Your app sends" },
              { value: "back", label: "The model sends back" },
            ]}
          />
        </header>
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, so the keyboard has to be able to reach it. */}
        <pre className="demo-json" tabIndex={0}>
          {JSON.stringify(tab === "sent" ? request : draft, null, 2)}
        </pre>
        <p className="demo-note">
          {tab === "sent"
            ? `The prompt, the page's context keys, the contract's hash and the values you marked shareable. No records: ${Object.values(rows).reduce((n, r) => n + r.length, 0)} stayed in the page.`
            : "A declarative spec: a query and a chart. No code, no URLs, no records. Your app validates it, runs the query on its own data and writes the description."}
        </p>
      </section>
    </div>
  );
}

// ── Step 4: the review sheet ─────────────────────────────────────────────

const LEVEL_LABEL: Record<ReviewItem["level"], string> = { ok: "OK", info: "Note", risky: "Confirm", blocking: "Fix first" };

export function ReviewStep({
  model,
  manifest,
  hash,
  signed,
  onSign,
  code,
  signer = "",
  fixedSigner = false,
  next,
}: {
  model: ContractModel;
  manifest: ContractManifest;
  hash: string;
  signed: ReviewRecord | null;
  onSign: (r: ReviewRecord | null) => void;
  code: string;
  /** Who is signing, when the page knows. */
  signer?: string;
  /** The person is signed in, so the signature takes their name and nobody types another. */
  fixedSigner?: boolean;
  /** Shown once signed, in place of the playground's "take it to your app". */
  next?: ReactNode;
}) {
  const signedIn = !!useAccount();
  const [items, setItems] = useState<ReviewItem[] | null>(null);
  const [acked, setAcked] = useState<Set<string>>(new Set());
  const [name, setName] = useState(signer);
  const [showText, setShowText] = useState(false);
  useEffect(() => {
    let live = true;
    void buildReview(manifest).then((x) => live && setItems(x));
    return () => void (live = false);
  }, [manifest]);
  if (!items) return <p className="wt-muted">Reading the contract…</p>;

  const blocking = items.filter((i) => i.level === "blocking");
  const risky = items.filter((i) => i.level === "risky");
  const left = risky.filter((i) => !acked.has(i.id)).length;
  const current = signed?.contractHash === hash ? signed : null;
  const ready = !blocking.length && risky.every((i) => acked.has(i.id)) && name.trim().length > 1;
  const sections = [...new Set(items.map((i) => i.section))];

  return (
    <div className="wt-body">
      <Callout tone={blocking.length ? "bad" : current ? "good" : "info"}>
        {blocking.length ? (
          <>
            <strong>
              {blocking.length} {blocking.length === 1 ? "item has" : "items have"} to be fixed before anyone can sign.
            </strong>{" "}
            Go back to the contract to fix {blocking.length === 1 ? "it" : "them"}.
          </>
        ) : current ? (
          <>
            <strong>
              Signed by {current.signer} for contract {manifest.version}.
            </strong>{" "}
            In your repository this is <code>{PRODUCT.reviewFile}</code>, and <code>{PRODUCT.cli} push</code> now accepts the contract. Change the contract and the signature no
            longer applies.
          </>
        ) : (
          <>
            <strong>Before the contract goes live, a named person reads this sheet and signs it.</strong> A coding agent can draft a contract but can't sign it. Confirm each item
            marked “Confirm”, then sign.
          </>
        )}
      </Callout>

      <div className="wt-review">
        {sections.map((s) => (
          <section key={s} className="wt-review-group" aria-label={s.toLowerCase()}>
            <h3 className="eyebrow">{s}</h3>
            <ul>
              {items
                .filter((i) => i.section === s)
                .map((i) => (
                  <li key={i.id} className={`wt-item wt-${i.level}`}>
                    <span className="wt-level">{LEVEL_LABEL[i.level]}</span>
                    <div>
                      <code>{i.text.trim()}</code>
                      {i.note && i.note !== "ok" && <p>{i.note}</p>}
                    </div>
                    {i.level === "risky" && !current && (
                      <label className="wt-ack">
                        <input
                          type="checkbox"
                          checked={acked.has(i.id)}
                          onChange={(e) =>
                            setAcked((a) => {
                              const n = new Set(a);
                              if (e.target.checked) n.add(i.id);
                              else n.delete(i.id);
                              return n;
                            })
                          }
                        />
                        Confirmed
                      </label>
                    )}
                  </li>
                ))}
            </ul>
          </section>
        ))}
      </div>

      {!current && !blocking.length && (
        <form
          className="wt-sign"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) onSign(signReview(manifest, hash, items, name.trim()));
          }}
        >
          {!fixedSigner && (
            <div className="cf-field">
              <label htmlFor="wt-signer">Your name or email</label>
              <input id="wt-signer" value={name} autoComplete="name" onChange={(e) => setName(e.target.value)} placeholder={`you@${model.app}`} />
            </div>
          )}
          <button type="submit" className="btn" disabled={!ready}>
            {fixedSigner ? `Sign as ${signer}` : "Sign the review"}
          </button>
          {!ready && (
            <p className="cf-hint">
              {left === 0
                ? "Add your name to sign."
                : left === 1
                  ? "Tick “Confirmed” on the item marked Confirm first."
                  : `Tick “Confirmed” on the ${left} items marked Confirm first.`}
            </p>
          )}
        </form>
      )}
      {current && next && (
        <div className="wt-next">
          {next}
          <button type="button" className="link-button" onClick={() => onSign(null)}>
            Remove the signature
          </button>
        </div>
      )}
      {current && !next && (
        <div className="wt-next">
          <h3 className="wt-h">Take it to your app</h3>
          <ol>
            <li>
              Save the contract as <code>{PRODUCT.configFile}</code> in your repository. <CopyButton text={code} label="Copy the file" className="btn btn-quiet btn-small" />
            </li>
            <li>
              Follow the <Link to="/docs/quickstart">quickstart</Link> from “Add the token route”: a provider, one slot, and your users can ask.
            </li>
            <li>
              {signedIn ? (
                <>
                  <Link to="/dashboard/new?from=playground">Add it to an app</Link> in your dashboard for keys, permissions and a push.
                </>
              ) : (
                <>
                  <Link to={`/signup?next=${encodeURIComponent("/dashboard/new?from=playground")}`}>Create an account</Link> and the contract comes along to your first app.
                </>
              )}
            </li>
          </ol>
          <button type="button" className="link-button" onClick={() => onSign(null)}>
            Remove the signature
          </button>
        </div>
      )}
      <button type="button" className="link-button wt-raw" aria-expanded={showText} onClick={() => setShowText((x) => !x)}>
        {showText ? "Hide" : "Show"} the sheet as <code>{PRODUCT.cli} review</code> prints it
      </button>
      {showText && (
        // biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, so the keyboard has to be able to reach it.
        <pre className="code-static" tabIndex={0}>
          {formatReview(manifest, items, current, hash)}
        </pre>
      )}
    </div>
  );
}
