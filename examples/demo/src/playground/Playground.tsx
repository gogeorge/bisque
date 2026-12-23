import { useMemo, useRef, useState } from "react";
import type { Identity } from "@bisquejs/core";
import { contract, DEMO_TODAY, expiringDraft, sankeyDraft, sankeyRefinedDraft } from "@bisquejs/fixture-4caster";
import { ArtifactBody, BisqueProvider, useBisque, type ConductorClient, type QueryState } from "@bisquejs/react";
import { describeDraft, isBoard, localize, renderDiagnostics, validateDraft, type DiagnosticsResponse, type ProposeRequest, type ProposeResponse } from "@bisquejs/spec";
import { allRecords, artifactStore, bisqueIntents, executor, host, makeConductor, MONTHS, readUser, signInAs, USERS } from "../host";
import { Inspector, Json } from "../inspector/Inspector";
import "./playground.css";

/**
 * The playground: the conductor and the host's checks without a host page
 * around them. Pick who is asking and where, send a prompt, and see the
 * answer, the host's validation, the describer's text and a live preview
 * side by side. The draft is editable, so specs can be tested without a model.
 */
export function Playground() {
  const [userId, setUserId] = useState(readUser);
  const [locale, setLocale] = useState(USERS[userId].locale);
  // A fresh client per user: each caches its own session token.
  // biome-ignore lint/correctness/useExhaustiveDependencies: userId is what makes a new client necessary.
  const conductor = useMemo(() => makeConductor(), [userId]);
  const identity = useMemo<Identity>(() => ({ ...USERS[userId], locale }), [userId, locale]);
  const [nav, setNav] = useState<{ at: number; name: string; args: Record<string, unknown> }[]>([]);
  const onNav = (name: string) => (args: Record<string, unknown>) => setNav((n) => [{ at: Date.now(), name, args }, ...n].slice(0, 5));

  return (
    <BisqueProvider
      config={contract}
      executor={executor}
      store={artifactStore}
      conductor={conductor}
      intents={bisqueIntents as never}
      navigation={{ "open.product": onNav("open.product"), "open.month": onNav("open.month") }}
      identity={identity}
      today={DEMO_TODAY}
      page="/playground"
      theme={{ accent: "#2f7d4f", surface: "#ffffff", ink: "#1d2420", radius: "8px", font: "sans" }}
      palette={["#2f7d4f", "#d08a2e", "#3d6fb6", "#b5476b", "#7b5cc4", "#8a8f2a", "#2d97a6", "#9c5a3c"]}
    >
      <header className="pg-bar">
        <a className="pg-back" href={import.meta.env.BASE_URL}>
          ← 4caster demo
        </a>
        <h1>Bisque playground</h1>
        <span className="pg-spacer" />
        <label>
          Signed in as{" "}
          <select
            value={userId}
            onChange={(e) => {
              signInAs(e.target.value);
              setUserId(e.target.value);
              setLocale(USERS[e.target.value].locale);
            }}
          >
            {Object.entries(USERS).map(([id, u]) => (
              <option key={id} value={id}>
                {u.name} ({u.role})
              </option>
            ))}
          </select>
        </label>
        <label>
          Language{" "}
          <select value={locale} onChange={(e) => setLocale(e.target.value)}>
            <option value="en">EN</option>
            <option value="ro">RO</option>
          </select>
        </label>
        <span className="pg-model">Model: {__MODEL_LABEL__}</span>
      </header>
      <Workbench key={userId} conductor={conductor} nav={nav} />
      <Inspector getRecords={allRecords} />
    </BisqueProvider>
  );
}

type Turn = { kind: "user"; text: string } | { kind: "reply"; res: ProposeResponse; ms: number } | { kind: "failed"; text: string };
type Origin = { kind: "model"; proposalId: string; repaired: boolean } | { kind: "example"; name: string } | { kind: "edited" };

const EXAMPLES: Record<string, { label: string; draft: unknown }> = {
  sankey: { label: "Sankey: sales by key account → product (Flow A)", draft: sankeyDraft },
  refined: { label: "Sankey refined: Metro and TABAC, in pieces", draft: sankeyRefinedDraft },
  expiring: { label: "Expiring lots → campaign drafts (Flow B)", draft: expiringDraft },
};

const pretty = (v: unknown) => JSON.stringify(v, null, 2);

function parseDraft(text: string): { ok: true; value: unknown } | { ok: false; error: string } | null {
  if (!text.trim()) return null;
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

function Workbench({ conductor, nav }: { conductor: ConductorClient; nav: { at: number; name: string; args: Record<string, unknown> }[] }) {
  const b = useBisque();
  const { manifest, locale } = b;
  const role = b.identity().role;
  const products = useMemo(() => host.get().products, []);

  // Request
  const [slot, setSlot] = useState("month.below-table");
  const [month, setMonth] = useState("2026-10-01");
  const [productId, setProductId] = useState(products[0]?.id ?? "");
  const [prompt, setPrompt] = useState("");
  const [refine, setRefine] = useState(true);
  const [busy, setBusy] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const history = useRef<{ role: "user" | "assistant"; text: string }[]>([]);

  // Draft
  const [draftText, setDraftText] = useState("");
  const [origin, setOrigin] = useState<Origin | null>(null);

  // Preview
  const [live, setLive] = useState(false);
  const [q, setQ] = useState<QueryState | null>(null);
  const [diag, setDiag] = useState<DiagnosticsResponse | { type: "failed"; message: string } | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const slotDecl = manifest.slots[slot];
  // Only the context the slot declares, as the host page would pass it. Memoized
  // (as is the draft below): the preview re-runs its query whenever either changes.
  const context = useMemo(() => {
    const all: Record<string, string> = { month, productId };
    return Object.fromEntries((slotDecl?.context ?? []).map((k) => [k, all[k]]));
  }, [slotDecl, month, productId]);

  const parsed = useMemo(() => parseDraft(draftText), [draftText]);
  const v = useMemo(() => (parsed?.ok ? validateDraft(parsed.value, manifest, { role }) : null), [parsed, manifest, role]);
  const draft = v?.ok ? v.draft : undefined;
  const described = draft ? describeDraft(draft, manifest, { locale, context }) : null;
  const draftKey = useMemo(() => (draft ? JSON.stringify(draft) : ""), [draft]);

  const load = (d: unknown, o: Origin) => {
    setDraftText(pretty(d));
    setOrigin(o);
    setQ(null);
    setDiag(null);
    setSaved(null);
  };

  const send = async (text: string) => {
    const p = text.trim();
    if (!p || busy || !b.hash) return;
    setBusy(true);
    setPrompt("");
    setTurns((t) => [...t, { kind: "user", text: p }]);
    const shared = await b.sharedValues();
    const req: ProposeRequest = {
      prompt: p,
      context: { page: "/playground", slot, locale, values: context },
      contract: { app: manifest.app, version: manifest.version, hash: b.hash },
      history: history.current.slice(-20),
      current: refine ? draft : undefined,
      sharedValues: Object.keys(shared).length ? shared : undefined,
    };
    history.current.push({ role: "user", text: p });
    const t0 = performance.now();
    try {
      const res = await conductor.propose(req);
      const ms = performance.now() - t0;
      setTurns((t) => [...t, { kind: "reply", res, ms }]);
      if (res.type === "proposal") {
        history.current.push({ role: "assistant", text: `Proposed: ${localize(res.draft.body.title, locale, manifest.defaultLocale)}${res.note ? `. ${res.note}` : ""}` });
        load(res.draft, { kind: "model", proposalId: res.proposalId, repaired: res.repaired });
      } else if (res.type === "ask") history.current.push({ role: "assistant", text: res.question });
      else if (res.type === "limit") history.current.push({ role: "assistant", text: res.message });
      else if (res.type === "answer") history.current.push({ role: "assistant", text: res.text });
    } catch (e) {
      setTurns((t) => [...t, { kind: "failed", text: e instanceof Error ? e.message : String(e) }]);
    } finally {
      setBusy(false);
    }
  };

  const reset = () => {
    setTurns([]);
    history.current = [];
    setDraftText("");
    setOrigin(null);
    setQ(null);
    setDiag(null);
    setSaved(null);
  };

  const diagnostics =
    draft && !isBoard(draft.body) && q?.result && origin?.kind === "model" ? renderDiagnostics(origin.proposalId, draft.body, q.result, { valid: q.validation.ok }) : null;
  const sendDiagnostics = async () => {
    if (!diagnostics || origin?.kind !== "model") return;
    try {
      const r = await conductor.diagnostics(origin.proposalId, diagnostics);
      if (r.type === "proposal") load(r.draft, { kind: "model", proposalId: r.proposalId, repaired: true });
      setDiag(r);
    } catch (e) {
      setDiag({ type: "failed", message: e instanceof Error ? e.message : String(e) });
    }
  };

  const apply = async () => {
    if (!draft) return;
    try {
      const a = await b.apply(draft, { history: history.current.slice(-20) });
      setSaved(`Saved as ${a.id} (rev ${a.rev}) ${manifest.slots[draft.placement.slot]?.label ?? draft.placement.slot}. Open the demo to see it in place.`);
    } catch (e) {
      setSaved(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="pg-grid">
      {/* 1. Request and conversation */}
      <section className="pg-col" aria-label="Request">
        <h2>Request</h2>
        <div className="pg-form">
          <label>
            Slot
            <select value={slot} onChange={(e) => setSlot(e.target.value)}>
              {Object.entries(manifest.slots).map(([id, s]) => (
                <option key={id} value={id}>
                  {id} · {s.label}
                </option>
              ))}
            </select>
          </label>
          {slotDecl?.context?.includes("month") && (
            <label>
              Month
              <select value={month} onChange={(e) => setMonth(e.target.value)}>
                {MONTHS.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </label>
          )}
          {slotDecl?.context?.includes("productId") && (
            <label>
              Product
              <select value={productId} onChange={(e) => setProductId(e.target.value)}>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <p className="pg-hint">
            Sends: slot, locale{slotDecl?.context?.length ? `, ${slotDecl.context.join(", ")}` : ""}, contract hash, history, shared values
            {refine && draft ? ", the current draft" : ""}.
          </p>
        </div>

        <div className="pg-convo" aria-live="polite">
          {turns.length === 0 && (
            <div className="pg-starters">
              <p className="pg-hint">Try one:</p>
              {[
                ...(slotDecl?.starters ?? []),
                "Sankey of each product's % of sales by key account",
                "Draft a 10% campaign for every product with lots expiring in 30 days",
                "email me expiring lots every Monday",
              ].map((s) => (
                <button type="button" key={s} className="pg-chip" onClick={() => void send(s)} disabled={busy || !b.hash}>
                  {s}
                </button>
              ))}
            </div>
          )}
          {turns.map((t, i) => (
            <TurnView key={i} t={t} onOption={(o) => void send(o)} busy={busy} />
          ))}
          {busy && <p className="pg-hint pg-thinking">Waiting for the conductor…</p>}
        </div>

        <form
          className="pg-send"
          onSubmit={(e) => {
            e.preventDefault();
            void send(prompt);
          }}
        >
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send(prompt);
              }
            }}
            placeholder="Describe a view or a tool…"
            aria-label="Prompt"
            rows={3}
          />
          <div className="pg-send-row">
            <label className="pg-check">
              <input type="checkbox" checked={refine} onChange={(e) => setRefine(e.target.checked)} /> Revise the current draft
            </label>
            <button type="button" className="pg-btn" onClick={reset}>
              Reset
            </button>
            <button type="submit" className="pg-btn primary" disabled={busy || !prompt.trim() || !b.hash}>
              Send
            </button>
          </div>
        </form>
      </section>

      {/* 2. Draft and host checks */}
      <section className="pg-col" aria-label="Draft">
        <div className="pg-col-head">
          <h2>Draft</h2>
          <OriginTag origin={origin} />
          <span className="pg-spacer" />
          <select
            aria-label="Load an example draft"
            value=""
            onChange={(e) => e.target.value && load(EXAMPLES[e.target.value].draft, { kind: "example", name: EXAMPLES[e.target.value].label })}
          >
            <option value="">Load example…</option>
            {Object.entries(EXAMPLES).map(([k, x]) => (
              <option key={k} value={k}>
                {x.label}
              </option>
            ))}
          </select>
          <button type="button" className="pg-btn" disabled={!parsed?.ok} onClick={() => parsed?.ok && setDraftText(pretty(parsed.value))}>
            Format
          </button>
        </div>
        <textarea
          className="pg-editor"
          spellCheck={false}
          value={draftText}
          onChange={(e) => {
            setDraftText(e.target.value);
            if (origin?.kind !== "edited") setOrigin({ kind: "edited" });
          }}
          placeholder="A proposal lands here. Or load an example, or paste a draft, and edit it: every keystroke is re-validated and re-previewed."
          aria-label="Draft JSON"
        />
        <div className="pg-checks">
          <h3>
            Host validator <span className="pg-muted">as {role}</span>
          </h3>
          {!parsed && <p className="pg-hint">No draft yet.</p>}
          {parsed && !parsed.ok && <p className="pg-bad">JSON: {parsed.error}</p>}
          {v &&
            (v.ok ? (
              <p className="pg-good">✓ Passes. Reads {v.touched.join(", ")}.</p>
            ) : (
              <p className="pg-bad">
                ✗ Rejected: {v.problems.length} problem{v.problems.length > 1 ? "s" : ""}
              </p>
            ))}
          {v && v.problems.length > 0 && (
            <ul className="pg-problems">
              {v.problems.map((p, i) => (
                <li key={i}>
                  <code>{p.path || "(draft)"}</code> <span className="pg-muted">{p.code}</span> {p.message}
                </li>
              ))}
            </ul>
          )}
          {v && v.warnings.length > 0 && (
            <>
              <h3>Warnings</h3>
              <ul className="pg-problems warn">
                {v.warnings.map((p, i) => (
                  <li key={i}>
                    <code>{p.path || "(draft)"}</code> {p.message}
                  </li>
                ))}
              </ul>
            </>
          )}
          {described && (
            <>
              <h3>
                Describer <span className="pg-muted">what the user reads, generated from the spec</span>
              </h3>
              <div className="pg-describe">
                <strong>{described.title}</strong>
                {described.lines.map((l, i) => (
                  <p key={i}>{l}</p>
                ))}
                <dl>
                  <dt>Reads</dt>
                  <dd>{described.reads.join(", ") || "nothing"}</dd>
                  <dt>Changes</dt>
                  <dd>{described.changes.join("; ") || "nothing"}</dd>
                  <dt>Placed</dt>
                  <dd>{described.placed}</dd>
                </dl>
              </div>
            </>
          )}
        </div>
      </section>

      {/* 3. Preview on this browser's data */}
      <section className="pg-col" aria-label="Preview">
        <div className="pg-col-head">
          <h2>Preview</h2>
          <span className="pg-muted">on the seeded data in this browser</span>
          <span className="pg-spacer" />
          <label className="pg-check" title="Lets clicks navigate and actions run intents, as a saved artifact would">
            <input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} /> Live actions
          </label>
          <button type="button" className="pg-btn primary" disabled={!draft} onClick={() => void apply()}>
            Save to demo
          </button>
        </div>
        {saved && <p className="pg-note">{saved}</p>}
        <div className="pg-preview">
          {draft ? (
            <ArtifactBody key={`${draftKey}|${live}`} draft={draft} artifactId={live ? "playground" : null} context={context} onQuery={setQ} />
          ) : (
            <p className="pg-hint">A valid draft previews here.</p>
          )}
        </div>
        {nav.length > 0 && (
          <div className="pg-checks">
            <h3>Navigation requested</h3>
            <ul className="pg-problems plain">
              {nav.map((n) => (
                <li key={n.at}>
                  <code>{n.name}</code> {JSON.stringify(n.args)}
                </li>
              ))}
            </ul>
          </div>
        )}
        {draft && q?.result && (
          <div className="pg-checks">
            <h3>Query result</h3>
            <dl className="pg-facts">
              <dt>Rows</dt>
              <dd>
                {q.result.rows.length}
                {q.result.truncated ? ` of ${q.result.total} (truncated by limit)` : ""}
              </dd>
              <dt>Columns</dt>
              <dd>
                {Object.entries(q.columns)
                  .map(([k, c]) => `${k}: ${c.type}`)
                  .join(" · ")}
              </dd>
              {Object.keys(q.params).length > 0 && (
                <>
                  <dt>Params</dt>
                  <dd>
                    {Object.entries(q.params)
                      .map(([k, x]) => `${k}=${String(x)}`)
                      .join(" · ")}
                  </dd>
                </>
              )}
              {q.result.resolution.length > 0 && (
                <>
                  <dt>Names</dt>
                  <dd>{q.result.resolution.map((r) => `“${r.literal}” ${r.status}${r.values.length ? ` → ${r.values.join(", ")}` : ""}`).join(" · ")}</dd>
                </>
              )}
            </dl>
            {q.error && <p className="pg-bad">{q.error}</p>}
            <details>
              <summary>First rows (stay in this browser)</summary>
              <Json value={q.result.rows.slice(0, 10)} />
            </details>
          </div>
        )}
        {diagnostics && (
          <div className="pg-checks">
            <div className="pg-col-head">
              <h3>Diagnostics</h3>
              <span className="pg-muted">bucketed shape the composer sends once per proposal</span>
              <span className="pg-spacer" />
              <button type="button" className="pg-btn" onClick={() => void sendDiagnostics()}>
                Send to conductor
              </button>
            </div>
            <Json value={diagnostics} />
            {diag && <p className={diag.type === "failed" || diag.type === "error" ? "pg-bad" : "pg-good"}>{diagLabel(diag)}</p>}
          </div>
        )}
      </section>
    </div>
  );
}

function diagLabel(d: DiagnosticsResponse | { type: "failed"; message: string }): string {
  if (d.type === "ok") return `Conductor: ok${d.note ? ` (${d.note})` : ""}`;
  if (d.type === "proposal") return "Conductor repaired the proposal; the new draft is loaded.";
  if (d.type === "code") return "Conductor repaired the code.";
  return `Conductor: ${d.message}`;
}

function OriginTag({ origin }: { origin: Origin | null }) {
  if (!origin) return null;
  if (origin.kind === "model") return <span className="pg-tag model">from the conductor{origin.repaired ? " · repaired" : ""}</span>;
  if (origin.kind === "example") return <span className="pg-tag">example</span>;
  return <span className="pg-tag edited">edited by hand</span>;
}

function TurnView({ t, onOption, busy }: { t: Turn; onOption: (o: string) => void; busy: boolean }) {
  const { locale, manifest } = useBisque();
  if (t.kind === "user") return <div className="pg-turn user">{t.text}</div>;
  if (t.kind === "failed") return <div className="pg-turn bad">Request failed: {t.text}</div>;
  const r = t.res;
  const ms = <span className="pg-ms">{t.ms < 1000 ? `${Math.round(t.ms)} ms` : `${(t.ms / 1000).toFixed(1)} s`}</span>;
  if (r.type === "proposal")
    return (
      <div className="pg-turn">
        <span className="pg-tag model">proposal</span> {localize(r.draft.body.title, locale, manifest.defaultLocale)} {r.repaired && <span className="pg-tag">repaired</span>}
        {ms}
        {r.note && <p className="pg-muted">{r.note}</p>}
      </div>
    );
  if (r.type === "ask")
    return (
      <div className="pg-turn">
        <span className="pg-tag">ask</span> {r.question}
        {ms}
        <div className="pg-options">
          {r.options.map((o) => (
            <button type="button" key={o} className="pg-chip" disabled={busy} onClick={() => onOption(o)}>
              {o}
            </button>
          ))}
        </div>
      </div>
    );
  if (r.type === "limit")
    return (
      <div className="pg-turn">
        <span className="pg-tag limit">limit</span> {r.message}
        {ms}
        {r.nearest && <p className="pg-muted">Nearest: {r.nearest}</p>}
      </div>
    );
  if (r.type === "answer")
    return (
      <div className="pg-turn">
        <span className="pg-tag">answer</span> {r.text}
        {ms}
      </div>
    );
  if (r.type === "theme")
    return (
      <div className="pg-turn">
        <span className="pg-tag model">theme</span>{" "}
        {Object.entries(r.tokens)
          .map(([k, v]) => `${k}: ${v}`)
          .join(", ")}
        {ms}
        {r.note && <p className="pg-muted">{r.note}</p>}
      </div>
    );
  if (r.type === "patch")
    return (
      <div className="pg-turn">
        <span className="pg-tag model">patch</span> {localize(r.draft.title, locale, manifest.defaultLocale)} {r.repaired && <span className="pg-tag">repaired</span>}
        {ms}
        {r.note && <p className="pg-muted">{r.note}</p>}
      </div>
    );
  if (r.type === "code")
    return (
      <div className="pg-turn">
        <span className="pg-tag model">code</span> {localize(r.draft.title, locale, manifest.defaultLocale)} {r.repaired && <span className="pg-tag">repaired</span>}
        {ms}
        {r.note && <p className="pg-muted">{r.note}</p>}
        <p className="pg-muted">Turbo code runs in the demo page, not in the playground's draft editor.</p>
      </div>
    );
  if (r.type === "automation")
    return (
      <div className="pg-turn">
        <span className="pg-tag model">automation</span> {localize(r.automation.title, locale, manifest.defaultLocale)} {r.repaired && <span className="pg-tag">repaired</span>}
        {ms}
        {r.note && <p className="pg-muted">{r.note}</p>}
      </div>
    );
  return (
    <div className="pg-turn bad">
      <span className="pg-tag bad">error</span> {r.message}
      {ms}
      {r.problems?.length ? (
        <ul className="pg-problems">
          {r.problems.map((p, i) => (
            <li key={i}>
              <code>{p.path}</code> {p.message}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
