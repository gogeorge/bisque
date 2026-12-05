import { useEffect, useMemo, useState } from "react";
import type { QueryResult } from "@crasi/bisque-ir";
import { automationAsDraft, describeAutomation, validateAutomation, type Automation } from "@crasi/bisque-spec";
import { useBisque } from "./provider";
import { Table } from "./renderers";
import { t } from "./i18n";

export type AutomationTurn = {
  kind: "automation";
  key: number;
  automation: Automation;
  /** The saved automation being revised, if any. */
  replaces?: string;
  status: "open" | "applied" | "discarded";
  repaired: boolean;
  note?: string;
};

/**
 * What an automation would report if it ran now, on the user's own data in
 * this browser. Same query the host's scheduler runs later on its server.
 */
export function useAutomationPreview(a: Automation): { result?: QueryResult; error?: string; ok: boolean } {
  const { manifest, executor, identity, today, dataVersion } = useBisque();
  const role = identity().role;
  const v = useMemo(() => validateAutomation(a, manifest, { role }), [a, manifest, role]);
  const [state, setState] = useState<{ key: string; result?: QueryResult; error?: string } | null>(null);
  const key = `${dataVersion}|${JSON.stringify(a.data)}`;
  useEffect(() => {
    if (!v.ok || !v.automation) return;
    let live = true;
    executor
      .run(v.automation.data, { manifest, today })
      .then((result) => live && setState({ key, result }))
      .catch((e: unknown) => live && setState({ key, error: e instanceof Error ? e.message : String(e) }));
    return () => void (live = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v, key, executor, manifest, today]);
  const cur = state?.key === key ? state : null;
  return { ok: v.ok, result: cur?.result, error: cur?.error };
}

/** The composer's card for an automation proposal: card text from code, today's matches, Apply. */
export function AutomationCard({ p, onApply, onDiscard }: { p: AutomationTurn; onApply: () => void; onDiscard: () => void }) {
  const b = useBisque();
  const { manifest, locale } = b;
  const open = p.status === "open";
  const d = useMemo(() => describeAutomation(p.automation, manifest, { locale }), [p.automation, manifest, locale]);
  const q = useAutomationPreview(p.automation);
  const draft = useMemo(() => automationAsDraft(p.automation), [p.automation]);
  const columns = useMemo(() => validateAutomation(p.automation, manifest, { role: b.identity().role }).columns, [p.automation, manifest, b]);
  const table = draft.body as Extract<typeof draft.body, { component: "table" }>;
  return (
    <div className={`bq-proposal${open ? "" : " bq-discarded"}`} data-bisque-automation-proposal="">
      <div className="bq-proposal-head">
        <b>{d.title}</b>
        <span className="bq-muted bq-small">{p.status === "applied" ? `${t(locale, "automationSaved")} ✓` : p.repaired ? t(locale, "adjusted") : t(locale, "automation")}</span>
      </div>
      <div className="bq-proposal-body">
        {d.lines.map((l, i) => (
          <p key={i}>{l}</p>
        ))}
        {p.note && <p className="bq-muted">{p.note}</p>}
        <dl className="bq-meta">
          <dt>{t(locale, "reads")}</dt>
          <dd>{d.reads.join(", ")}</dd>
          <dt>{t(locale, "changes")}</dt>
          <dd>{d.changes.join("; ") || t(locale, "nothing")}</dd>
          <dt>{t(locale, "placed")}</dt>
          <dd>
            {t(locale, "runsOnServer")} · {t(locale, "forYou")}
          </dd>
        </dl>
        {open && (
          <div className="bq-actions" style={{ marginTop: 4 }}>
            <button type="button" className="bq-btn" onClick={onDiscard}>
              {t(locale, "discard")}
            </button>
            <button type="button" className="bq-btn bq-primary" onClick={onApply} disabled={!q.ok}>
              {t(locale, "apply")}
            </button>
          </div>
        )}
        {open && (
          <div className="bq-preview">
            {q.error && <p className="bq-error">{q.error}</p>}
            {!q.error && !q.result && <p className="bq-muted bq-small">…</p>}
            {q.result && q.result.total === 0 && <p className="bq-muted bq-small">{t(locale, "noMatchesToday")}</p>}
            {q.result && q.result.total > 0 && (
              <>
                <div className="bq-muted bq-small" style={{ marginBottom: 6 }}>
                  {t(locale, "matchesToday")}: {q.result.total}. {t(locale, "firstRun")}.
                </div>
                <Table spec={table} rows={q.result.rows} columns={columns} locale={locale} defaultLocale={manifest.defaultLocale} palette={b.palette} />
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
