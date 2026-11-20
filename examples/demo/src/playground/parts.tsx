import { expiringDraft, sankeyDraft, sankeyRefinedDraft } from "@bisque/fixture-4caster";
import { useBisque, type QueryState } from "@bisque/react";
import { Json } from "../inspector/Detail";
import { localize, type DiagnosticsResponse, type ProposeResponse } from "@bisque/spec";

/** The workbench's pieces: example drafts, the conversation turn view, and labels. */
export type Turn = { kind: "user"; text: string } | { kind: "reply"; res: ProposeResponse; ms: number } | { kind: "failed"; text: string };
export type Origin = { kind: "model"; proposalId: string; repaired: boolean } | { kind: "example"; name: string } | { kind: "edited" };

export const EXAMPLES: Record<string, { label: string; draft: unknown }> = {
  sankey: { label: "Sankey: sales by key account → product (Flow A)", draft: sankeyDraft },
  refined: { label: "Sankey refined: Alder and Brightway, in pieces", draft: sankeyRefinedDraft },
  expiring: { label: "Expiring lots → campaign drafts (Flow B)", draft: expiringDraft },
};

export const pretty = (v: unknown) => JSON.stringify(v, null, 2);

export function parseDraft(text: string): { ok: true; value: unknown } | { ok: false; error: string } | null {
  if (!text.trim()) return null;
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export function diagLabel(d: DiagnosticsResponse | { type: "failed"; message: string }): string {
  if (d.type === "ok") return `Conductor: ok${d.note ? ` (${d.note})` : ""}`;
  if (d.type === "proposal") return "Conductor repaired the proposal; the new draft is loaded.";
  return `Conductor: ${d.message}`;
}

export function OriginTag({ origin }: { origin: Origin | null }) {
  if (!origin) return null;
  if (origin.kind === "model") return <span className="pg-tag model">from the conductor{origin.repaired ? " · repaired" : ""}</span>;
  if (origin.kind === "example") return <span className="pg-tag">example</span>;
  return <span className="pg-tag edited">edited by hand</span>;
}

export function TurnView({ t, onOption, busy }: { t: Turn; onOption: (o: string) => void; busy: boolean }) {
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

/** Navigation the preview asked the host for, when live actions are on. */
export function NavigationList({ nav }: { nav: { at: number; name: string; args: Record<string, unknown> }[] }) {
  if (!nav.length) return null;
  return (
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
  );
}

/** What the preview's query returned: counts, columns, params and how names resolved. */
export function QueryFacts({ q }: { q: QueryState }) {
  const result = q.result;
  if (!result) return null;
  return (
    <div className="pg-checks">
      <h3>Query result</h3>
      <dl className="pg-facts">
        <dt>Rows</dt>
        <dd>
          {result.rows.length}
          {result.truncated ? ` of ${result.total} (truncated by limit)` : ""}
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
        {result.resolution.length > 0 && (
          <>
            <dt>Names</dt>
            <dd>{result.resolution.map((r) => `“${r.literal}” ${r.status}${r.values.length ? ` → ${r.values.join(", ")}` : ""}`).join(" · ")}</dd>
          </>
        )}
      </dl>
      {q.error && <p className="pg-bad">{q.error}</p>}
      <details>
        <summary>First rows (stay in this browser)</summary>
        <Json value={result.rows.slice(0, 10)} />
      </details>
    </div>
  );
}

/** The bucketed diagnostics the composer would send once per proposal, and the conductor's answer. */
export function DiagnosticsPanel({
  diagnostics,
  diag,
  onSend,
}: {
  diagnostics: unknown;
  diag: DiagnosticsResponse | { type: "failed"; message: string } | null;
  onSend: () => void;
}) {
  return (
    <div className="pg-checks">
      <div className="pg-col-head">
        <h3>Diagnostics</h3>
        <span className="pg-muted">bucketed shape the composer sends once per proposal</span>
        <span className="pg-spacer" />
        <button type="button" className="pg-btn" onClick={onSend}>
          Send to conductor
        </button>
      </div>
      <Json value={diagnostics} />
      {diag && <p className={diag.type === "failed" || diag.type === "error" ? "pg-bad" : "pg-good"}>{diagLabel(diag)}</p>}
    </div>
  );
}
