import { expiringDraft, sankeyDraft, sankeyRefinedDraft } from "@bisque/fixture-4caster";
import { useBisque } from "@bisque/react";
import { localize, type DiagnosticsResponse, type ProposeResponse } from "@bisque/spec";

/** The workbench's pieces: example drafts, the conversation turn view, and labels. */
export type Turn = { kind: "user"; text: string } | { kind: "reply"; res: ProposeResponse; ms: number } | { kind: "failed"; text: string };
export type Origin = { kind: "model"; proposalId: string; repaired: boolean } | { kind: "example"; name: string } | { kind: "edited" };

export const EXAMPLES: Record<string, { label: string; draft: unknown }> = {
  sankey: { label: "Sankey: sales by key account → product (Flow A)", draft: sankeyDraft },
  refined: { label: "Sankey refined: Metro and TABAC, in pieces", draft: sankeyRefinedDraft },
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
