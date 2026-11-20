import { useMemo, useState, type ReactNode } from "react";
import type { Role } from "@bisque/core";
import { describeAutomation, describeDraft, validateAutomation, validateDraft, type ProposeRequest, type ProposeResponse } from "@bisque/spec";
import { useBisque } from "@bisque/react";
import type { ConductorEvent, InspectorEvent } from "./bus";
import type { CustodyReport } from "./custody";

type Tab = "overview" | "request" | "response" | "custody";

/** Formatting shared with the event list. */
export const time = (at: number) => new Date(at).toLocaleTimeString("en-GB", { hour12: false });
export const ms = (n?: number) => (n == null ? "" : n < 1000 ? `${Math.round(n)} ms` : `${(n / 1000).toFixed(1)} s`);
export const clip = (s: string, n = 48) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
export const custodyLabel = (leaks: number) => (leaks ? `⚠ ${leaks} record value${leaks > 1 ? "s" : ""} sent` : "custody ✓");

/** The drawer's right-hand side: one event in full, with the host's re-validation and the custody scan. */
export function Detail({ e, custody }: { e: InspectorEvent; custody?: CustodyReport }) {
  const tabs: Tab[] = e.kind === "conductor" ? ["overview", "request", "response", "custody"] : ["overview"];
  const [tab, setTab] = useState<Tab>("overview");
  return (
    <>
      <div className="insp-tabs" role="tablist">
        {tabs.map((t) => (
          <button type="button" key={t} role="tab" aria-selected={tab === t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>
            {t[0].toUpperCase() + t.slice(1)}
            {t === "custody" && custody ? (custody.leaked.length ? " ⚠" : " ✓") : ""}
          </button>
        ))}
      </div>
      <div className="insp-pane">
        {tab === "overview" && <Overview e={e} custody={custody} />}
        {tab === "request" && e.kind === "conductor" && <Json value={e.request} />}
        {tab === "response" &&
          e.kind === "conductor" &&
          (e.response === undefined ? <p className="insp-empty">{e.error ?? "Waiting for the conductor…"}</p> : <Json value={e.response} />)}
        {tab === "custody" && custody && <Custody r={custody} />}
      </div>
    </>
  );
}

function Overview({ e, custody }: { e: InspectorEvent; custody?: CustodyReport }) {
  if (e.kind === "token")
    return (
      <Facts>
        <Fact k="Status">{e.status ?? "…"}</Fact>
        {e.claims && (
          <>
            <Fact k="User">{e.claims.sub}</Fact>
            <Fact k="Role">{e.claims.role}</Fact>
            <Fact k="Tenant">{e.claims.tenant}</Fact>
            <Fact k="App">{e.claims.app}</Fact>
            <Fact k="Expires">{new Date(e.claims.exp * 1000).toLocaleTimeString()}</Fact>
          </>
        )}
        <Fact k="Note">Minted by the host's own token route with the secret key; the browser only ever sees this short-lived token.</Fact>
      </Facts>
    );
  if (e.kind === "intent")
    return (
      <>
        <Facts>
          <Fact k="Intent">{e.intent}</Fact>
          <Fact k="Artifact">{e.artifactId ?? "host UI"}</Fact>
          <Fact k="Result">{e.status === "running" ? "running…" : e.status === "ok" ? "written" : `failed: ${e.error}`}</Fact>
          {e.status === "ok" && <Fact k="Undo">{(e.result as { undo?: unknown } | undefined)?.undo ? "available" : "none"}</Fact>}
          <Fact k="Duration">{ms(e.ms)}</Fact>
        </Facts>
        <h4>Arguments (after the host's schema check and confirm)</h4>
        <Json value={e.args} />
        {e.result !== undefined && (
          <>
            <h4>Handler result</h4>
            <Json value={e.result} />
          </>
        )}
      </>
    );
  if (e.kind === "artifact")
    return (
      <Facts>
        <Fact k="Operation">{e.op}</Fact>
        <Fact k="Artifact">{e.artifactId}</Fact>
        {e.title && <Fact k="Title">{e.title}</Fact>}
        {e.rev != null && <Fact k="Revision">{e.rev}</Fact>}
        {e.error && <Fact k="Error">{e.error}</Fact>}
      </Facts>
    );
  if (e.kind === "feedback")
    return (
      <Facts>
        <Fact k="Rating">{e.rating === "up" ? "👍 good" : "👎 bad"}</Fact>
        <Fact k="Reply">{e.reply}</Fact>
        <Fact k="Prompt">{e.prompt}</Fact>
        {e.proposalId && <Fact k="Proposal">{e.proposalId}</Fact>}
        {e.slot && <Fact k="Slot">{e.slot}</Fact>}
        <Fact k="Sent to the conductor">no: ratings stay with the host</Fact>
      </Facts>
    );
  return <ConductorOverview e={e} custody={custody} />;
}

function ConductorOverview({ e, custody }: { e: ConductorEvent; custody?: CustodyReport }) {
  const { manifest, locale } = useBisque();
  const head = (
    <Facts>
      <Fact k="Call">
        {e.method} {e.path}
      </Fact>
      <Fact k="Status">
        {e.error ? `network error: ${e.error}` : (e.status ?? "waiting…")}
        {e.ms != null ? ` · ${ms(e.ms)}` : ""}
      </Fact>
      {e.as && (
        <Fact k="As">
          {e.as.sub} ({e.as.role}) · tenant {e.as.tenant}
        </Fact>
      )}
      {custody && (
        <Fact k="Custody">
          {custody.leaked.length ? (
            <span className="insp-err">{custody.leaked.length} record value(s) outside what the user typed</span>
          ) : (
            <span className="insp-ok">no record values outside what the user typed</span>
          )}
        </Fact>
      )}
    </Facts>
  );

  if (e.path.endsWith("/propose")) {
    const req = e.request as ProposeRequest;
    const res = e.response as ProposeResponse | undefined;
    return (
      <>
        {head}
        <h4>What crossed to the conductor</h4>
        <Facts>
          <Fact k="Prompt">“{req.prompt}”</Fact>
          <Fact k="Context">
            {Object.entries({ page: req.context.page, slot: req.context.slot, locale: req.context.locale, ...req.context.values })
              .filter(([, v]) => v != null)
              .map(([k, v]) => `${k}=${v}`)
              .join(" · ")}
          </Fact>
          <Fact k="Contract">
            {req.contract.app} {req.contract.version} · {req.contract.hash.slice(0, 12)}…
          </Fact>
          <Fact k="History">{req.history?.length ?? 0} turn(s)</Fact>
          <Fact k="Revising">{req.current ? "yes, the current draft is attached" : "no"}</Fact>
          <Fact k="Shared">
            {req.sharedValues
              ? Object.entries(req.sharedValues)
                  .map(([k, v]) => `${k}: ${v.length} values`)
                  .join(" · ")
              : "none"}
          </Fact>
        </Facts>
        {res && <ProposalCheck res={res} req={req} role={e.as?.role} manifest={manifest} locale={locale} />}
      </>
    );
  }
  if (e.path.includes("diagnostics")) {
    const d = e.request as { rows: string; distinct: Record<string, string>; nullShare: Record<string, number>; renderErrors: string[]; truncated: boolean };
    const res = e.response as { type?: string; note?: string } | undefined;
    return (
      <>
        {head}
        <h4>Bucketed shape sent (never values)</h4>
        <Facts>
          <Fact k="Rows">{d.rows}</Fact>
          <Fact k="Distinct">
            {Object.entries(d.distinct)
              .map(([k, v]) => `${k}: ${v}`)
              .join(" · ") || "—"}
          </Fact>
          <Fact k="Null share">
            {Object.entries(d.nullShare)
              .map(([k, v]) => `${k}: ${v}`)
              .join(" · ") || "—"}
          </Fact>
          <Fact k="Render errors">{d.renderErrors.join(", ") || "none"}</Fact>
          <Fact k="Truncated">{String(d.truncated)}</Fact>
        </Facts>
        {res && (
          <>
            <h4>Answer</h4>
            <Facts>
              <Fact k="Type">{res.type}</Fact>
              {res.note && <Fact k="Note">{res.note}</Fact>}
            </Facts>
          </>
        )}
      </>
    );
  }
  return head;
}

function ProposalCheck({
  res,
  req,
  role,
  manifest,
  locale,
}: {
  res: ProposeResponse;
  req: ProposeRequest;
  role?: string;
  manifest: ReturnType<typeof useBisque>["manifest"];
  locale: string;
}) {
  if (res.type === "ask")
    return (
      <>
        <h4>Answer: a question</h4>
        <p>{res.question}</p>
        {res.options.length > 0 && <p className="insp-muted">Options: {res.options.join(" · ")}</p>}
      </>
    );
  if (res.type === "answer")
    return (
      <>
        <h4>Answer: text</h4>
        <p>{res.text}</p>
      </>
    );
  if (res.type === "limit")
    return (
      <>
        <h4>Answer: outside what v1 can do</h4>
        <p>{res.message}</p>
        <Facts>
          <Fact k="Capability">{res.capability}</Fact>
          {res.nearest && <Fact k="Nearest">{res.nearest}</Fact>}
        </Facts>
      </>
    );
  if (res.type === "error")
    return (
      <>
        <h4>Answer: error</h4>
        <p className="insp-err">{res.message}</p>
        <Problems list={res.problems ?? []} />
      </>
    );
  if (res.type === "theme")
    return (
      <>
        <h4>Answer: a theme {res.repaired && <span className="insp-pill">repaired once</span>}</h4>
        <Facts>
          {Object.entries(res.tokens).map(([k, val]) => (
            <Fact key={k} k={k}>
              {val}
            </Fact>
          ))}
          {res.note && <Fact k="Model note">{res.note}</Fact>}
        </Facts>
      </>
    );
  if (res.type === "automation") {
    const av = validateAutomation(res.automation, manifest, { role: (role ?? "member") as Role });
    const ad = describeAutomation(res.automation, manifest, { locale });
    return (
      <>
        <h4>Answer: an automation {res.repaired && <span className="insp-pill">repaired once</span>}</h4>
        <Facts>
          <Fact k="Proposal">{res.proposalId}</Fact>
          <Fact k="Host check">
            {av.ok ? <span className="insp-ok">passes the host's validator ({role ?? "member"})</span> : <span className="insp-err">rejected by the host</span>}
          </Fact>
          {res.note && <Fact k="Model note">{res.note}</Fact>}
        </Facts>
        <Problems list={av.problems} />
        <h4>What the user is shown (from code, not the model)</h4>
        <div className="insp-describe">
          <strong>{ad.title}</strong>
          {ad.lines.map((l, i) => (
            <p key={i}>{l}</p>
          ))}
        </div>
      </>
    );
  }
  const v = validateDraft(res.draft, manifest, { role: (role ?? "member") as Role });
  const d = v.ok && v.draft ? describeDraft(v.draft, manifest, { locale, context: req.context.values }) : null;
  return (
    <>
      <h4>Answer: a proposal {res.repaired && <span className="insp-pill">repaired once</span>}</h4>
      <Facts>
        <Fact k="Proposal">{res.proposalId}</Fact>
        <Fact k="Component">
          {res.draft.body.component} · {res.draft.placement.slot}
        </Fact>
        <Fact k="Host check">
          {v.ok ? <span className="insp-ok">passes the host's validator ({role ?? "member"})</span> : <span className="insp-err">rejected by the host</span>}
        </Fact>
        {res.note && <Fact k="Model note">{res.note}</Fact>}
      </Facts>
      <Problems list={v.problems} />
      {v.warnings.length > 0 && (
        <>
          <h4>Warnings</h4>
          <Problems list={v.warnings} />
        </>
      )}
      {d && (
        <>
          <h4>What the user is shown (from code, not the model)</h4>
          <div className="insp-describe">
            <strong>{d.title}</strong>
            {d.lines.map((l, i) => (
              <p key={i}>{l}</p>
            ))}
            <p className="insp-muted">
              Reads {d.reads.join(", ") || "nothing"} · {d.changes.length ? `Changes: ${d.changes.join("; ")}` : "Changes nothing"} · {d.placed}
            </p>
          </div>
        </>
      )}
    </>
  );
}

function Custody({ r }: { r: CustodyReport }) {
  return (
    <>
      <p className="insp-muted">
        Checked this request against the host's records, derived ones included: {r.checked.text} text values (every declared text field except shared ones) and {r.checked.numbers}{" "}
        distinctive numbers. Whole numbers under 100, round hundreds and years are not checked, and neither are totals computed on the page.
      </p>
      {r.leaked.length === 0 ? (
        <p className="insp-ok">✓ No record values outside the prompt and history.</p>
      ) : (
        <>
          <p className="insp-err">✗ Record values in parts of the request the user did not type:</p>
          <HitTable hits={r.leaked} />
        </>
      )}
      {r.typed.length > 0 && (
        <>
          <h4>Typed by the user (their own disclosure)</h4>
          <HitTable hits={r.typed} />
        </>
      )}
      {r.possible.length > 0 && (
        <>
          <h4>Numbers in the draft that also occur in records (usually a limit or threshold, by chance)</h4>
          <HitTable hits={r.possible} />
        </>
      )}
      <h4>Shared lookup values (allowed: the host marks these fields “share”)</h4>
      {Object.keys(r.shared).length ? (
        <Facts>
          {Object.entries(r.shared).map(([k, n]) => (
            <Fact key={k} k={k}>
              {n} values
            </Fact>
          ))}
        </Facts>
      ) : (
        <p className="insp-muted">None in this request.</p>
      )}
    </>
  );
}

function HitTable({ hits }: { hits: { path: string; value: string; field: string }[] }) {
  return (
    <table className="insp-table">
      <thead>
        <tr>
          <th>Where in the request</th>
          <th>Value</th>
          <th>From</th>
        </tr>
      </thead>
      <tbody>
        {hits.map((h, i) => (
          <tr key={i}>
            <td>
              <code>{h.path}</code>
            </td>
            <td>{h.value}</td>
            <td>{h.field}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Problems({ list }: { list: { path: string; message: string }[] }) {
  if (!list.length) return null;
  return (
    <ul className="insp-problems">
      {list.map((p, i) => (
        <li key={i}>
          <code>{p.path || "(draft)"}</code> {p.message}
        </li>
      ))}
    </ul>
  );
}

function Facts({ children }: { children: ReactNode }) {
  return <dl className="insp-facts">{children}</dl>;
}

function Fact({ k, children }: { k: string; children: ReactNode }) {
  return (
    <>
      <dt>{k}</dt>
      <dd>{children}</dd>
    </>
  );
}

export function Json({ value }: { value: unknown }) {
  const text = useMemo(() => JSON.stringify(value, (_, v) => (typeof v === "function" ? "[function]" : v), 2) ?? "undefined", [value]);
  const [copied, setCopied] = useState(false);
  return (
    <div className="insp-json">
      <button
        type="button"
        className="insp-btn insp-copy"
        onClick={() =>
          void navigator.clipboard?.writeText(text).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          })
        }
      >
        {copied ? "Copied" : "Copy"}
      </button>
      <pre>{text}</pre>
    </div>
  );
}
