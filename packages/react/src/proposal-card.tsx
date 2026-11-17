import { useMemo, useRef, useState } from "react";
import type { MatchResolution } from "@bisque/ir";
import { pickMatch } from "@bisque/ir";
import { adjustables, applyAdjustment, describeDraft, diffDrafts, validateDraft, type Draft } from "@bisque/spec";
import { ArtifactBody } from "./artifact-view";
import { useBisque } from "./provider";
import type { QueryState } from "./run";
import { t } from "./i18n";
import type { ProposalTurn } from "./composer-turns";

/** The composer's card for a view proposal: code-written description, adjustments, preview, Apply. */
export function ProposalCard({
  p,
  slotContext,
  onApply,
  onDiscard,
  onChange,
  onQuery,
}: {
  p: ProposalTurn;
  slotContext: Record<string, unknown>;
  onApply: () => void;
  onDiscard: () => void;
  onChange: (d: Draft) => void;
  onQuery: (q: QueryState, renderError: boolean) => void;
}) {
  const b = useBisque();
  const { manifest, locale } = b;
  const [adjusting, setAdjusting] = useState(false);
  const [resolution, setResolution] = useState<MatchResolution[]>([]);
  const renderError = useRef(false);
  const d = useMemo(() => describeDraft(p.draft, manifest, { locale, context: slotContext }), [p.draft, manifest, locale, slotContext]);
  const diff = useMemo(() => (p.base ? diffDrafts(p.base, p.draft, manifest, { locale }) : []), [p.base, p.draft, manifest, locale]);
  const controls = useMemo(() => adjustables(p.draft, manifest), [p.draft, manifest]);
  const open = p.status === "open";
  const valid = validateDraft(p.draft, manifest, { role: b.identity().role }).ok;

  const pick = (r: MatchResolution, value: string) =>
    onChange({ ...p.draft, body: { ...p.draft.body, data: pickMatch(p.draft.body.data, r.field, r.literal, value) } as Draft["body"] });

  return (
    <div className={`bq-proposal${open ? "" : " bq-discarded"}`}>
      <div className="bq-proposal-head">
        <b>{d.title}</b>
        <span className="bq-muted bq-small">{p.status === "applied" ? `${t(locale, "added")} ✓` : p.repaired || p.adjusted ? t(locale, "adjusted") : ""}</span>
      </div>
      <div className="bq-proposal-body">
        {d.lines.map((l, i) => (
          <p key={i}>{l}</p>
        ))}
        {d.checks.length > 0 && (
          <div className="bq-checks">
            <b>{t(locale, "worthChecking")}</b>
            <ul>
              {d.checks.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          </div>
        )}
        {p.note && <p className="bq-muted">{p.note}</p>}
        {diff.length > 0 && (
          <ul className="bq-diff">
            {diff.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        )}
        {resolution
          .filter((r) => r.status === "ambiguous")
          .map((r) => (
            <div key={`${r.field}|${r.literal}`}>
              <span className="bq-small">
                {t(locale, "which")} “{r.literal}”:{" "}
              </span>
              {r.values.map((v) => (
                <button type="button" key={v} className="bq-chip" disabled={!open} onClick={() => pick(r, v)}>
                  {v}
                </button>
              ))}
            </div>
          ))}
        {resolution
          .filter((r) => r.status === "unmatched")
          .map((r) => (
            <p key={`${r.field}|${r.literal}`} className="bq-error">
              {t(locale, "noMatch")} “{r.literal}”.
            </p>
          ))}
        {/* Actions before the preview: a 50-row table must not push Apply out of sight. */}
        <dl className="bq-meta">
          <dt>{t(locale, "reads")}</dt>
          <dd>{d.reads.join(", ")}</dd>
          <dt>{t(locale, "changes")}</dt>
          <dd>{d.changes.length ? d.changes.join("; ") : t(locale, "nothing")}</dd>
          <dt>{t(locale, "placed")}</dt>
          <dd>
            {d.placed} · {t(locale, "forYou")}
          </dd>
        </dl>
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
        {open && adjusting && (
          <div className="bq-adjust">
            {controls.map((c) => (
              // biome-ignore lint/a11y/noLabelWithoutControl: the control is inside, one of the two branches below.
              <label key={c.id} style={{ display: "contents" }}>
                <span>{c.label}</span>
                {c.type === "number" ? (
                  <input
                    type="number"
                    min={c.min}
                    max={c.max}
                    step={c.step ?? 1}
                    value={c.value}
                    onChange={(e) => e.target.value && onChange(applyAdjustment(p.draft, c.id, Number(e.target.value)))}
                  />
                ) : (
                  <select value={c.value} onChange={(e) => onChange(applyAdjustment(p.draft, c.id, e.target.value))}>
                    {c.options.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                )}
              </label>
            ))}
          </div>
        )}
        {open && (
          <div className="bq-preview">
            <div className="bq-muted bq-small" style={{ marginBottom: 6 }}>
              {t(locale, "livePreview")}
            </div>
            <ArtifactBody
              draft={p.draft}
              artifactId={null}
              context={slotContext}
              onRenderError={() => (renderError.current = true)}
              onQuery={(q) => {
                setResolution(q.result?.resolution ?? []);
                onQuery(q, renderError.current);
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
