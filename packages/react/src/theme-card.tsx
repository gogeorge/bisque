import { useEffect, useMemo, useState } from "react";
import { describeTheme, mergeTheme, validateThemeTokens } from "@bisque/spec";
import { ThemeControls, ThemeSwatches } from "./theme-controls";
import { useBisque } from "./provider";
import { t } from "./i18n";
import type { ThemeTurn } from "./composer-turns";

/** The composer's card for a theme proposal. */
export function ThemeCard({ p, onApply, onDiscard, onChange }: { p: ThemeTurn; onApply: () => void; onDiscard: () => void; onChange: (tokens: Record<string, string>) => void }) {
  const b = useBisque();
  const { manifest, locale } = b;
  const [adjusting, setAdjusting] = useState(false);
  const open = p.status === "open";
  const merged = useMemo(() => mergeTheme(p.base, p.tokens, manifest), [p.base, p.tokens, manifest]);
  const lines = useMemo(() => describeTheme(p.base, merged, manifest), [p.base, merged, manifest]);
  const valid = validateThemeTokens(p.tokens, manifest, { role: b.identity().role }).ok;
  const preview = b.previewTheme;
  useEffect(() => {
    if (open) preview(merged);
  }, [open, merged, preview]);
  return (
    <div className={`bq-proposal${open ? "" : " bq-discarded"}`} data-bisque-theme-proposal="">
      <div className="bq-proposal-head">
        <b>{t(locale, "themeTitle")}</b>
        <span className="bq-muted bq-small">
          {p.status === "applied" ? `${t(locale, "added")} ✓` : p.repaired || p.adjusted ? t(locale, "adjusted") : open ? t(locale, "previewing") : ""}
        </span>
      </div>
      <div className="bq-proposal-body">
        <ul className="bq-diff">
          {lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
        <ThemeSwatches tokens={merged} />
        {p.note && <p className="bq-muted">{p.note}</p>}
        <dl className="bq-meta">
          <dt>{t(locale, "changes")}</dt>
          <dd>{t(locale, "themeScope")}</dd>
        </dl>
        {open && adjusting && <ThemeControls values={merged} onChange={(k, v) => onChange({ ...p.tokens, [k]: v })} />}
        {open && (
          <div className="bq-actions" style={{ marginTop: 4 }}>
            <button type="button" className="bq-btn" onClick={onDiscard}>
              {t(locale, "discard")}
            </button>
            <button type="button" className="bq-btn" onClick={() => setAdjusting((a) => !a)} aria-expanded={adjusting}>
              {t(locale, "adjust")}
            </button>
            <button type="button" className="bq-btn bq-primary" onClick={onApply} disabled={!valid}>
              {t(locale, "apply")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
