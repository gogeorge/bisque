import { useEffect, useRef, type RefObject } from "react";
import type { ConfirmRequest } from "./intents";
import { formatCell } from "./format";
import { t } from "./i18n";
import { useBisque } from "./provider";

export type Toast = { id: number; text: string; undo?: () => void | Promise<void> };

function formatArg(v: unknown, format: string | undefined, locale: string): string {
  if (Array.isArray(v)) return v.length ? v.map(String).join(", ") : format === "list" ? "all" : "—";
  if (format === "percent") return formatCell(v, "percent", locale);
  if (format === "money") return formatCell(v, "money", locale);
  if (format === "date") return formatCell(v, "date", locale);
  return v == null ? "—" : String(v);
}

/**
 * The host-rendered confirm (P4, Fig. 9). Drawn by the provider in the host's
 * DOM, outside any artifact, listing the exact arguments that will run.
 */
export function ConfirmDialog({ req, onDone }: { req: ConfirmRequest; onDone: (ok: boolean) => void }) {
  const { locale, config } = useBisque();
  const okRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    okRef.current?.focus();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onDone(false);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onDone]);
  if (req.steps && req.steps.length > 0) return <PlanDialog req={req} steps={req.steps} onDone={onDone} okRef={okRef} />;
  const n = req.calls.length;
  const shown = req.calls.slice(0, 5);
  const keys = Object.keys(req.calls[0] ?? {});
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking the backdrop cancels; Escape does the same, above.
    <div className="bq-overlay" role="presentation" onClick={() => onDone(false)}>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: only keeps clicks inside the dialog from reaching the backdrop. */}
      <div className="bq-dialog" role="alertdialog" aria-modal="true" aria-labelledby="bq-confirm-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="bq-confirm-title" className="bq-dialog-title">
          {t(locale, "confirm")}: {req.label}
          {n > 1 ? ` (${n})` : ""} <span className="bq-muted">· {config.app}</span>
        </h2>
        {req.artifactTitle && <p className="bq-muted bq-small">{req.artifactTitle}</p>}
        <div className="bq-confirm-list">
          <table className="bq-table">
            <thead>
              <tr>
                {keys.map((k) => (
                  <th key={k}>{req.fields[k]?.label ?? k}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((c, i) => (
                <tr key={i}>
                  {keys.map((k) => (
                    <td key={k}>{formatArg(c[k], req.fields[k]?.format, locale)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {n > shown.length && <p className="bq-muted bq-small">… {n - shown.length} more</p>}
        </div>
        <div className="bq-actions">
          <button type="button" className="bq-btn" onClick={() => onDone(false)}>
            {t(locale, "cancel")}
          </button>
          <button type="button" ref={okRef} className="bq-btn bq-primary" onClick={() => onDone(true)}>
            {n > 1 ? `${req.label} × ${n}` : t(locale, "confirm")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** One confirm for a plan of several changes: every step, in the order it runs. */
function PlanDialog({
  req,
  steps,
  onDone,
  okRef,
}: {
  req: ConfirmRequest;
  steps: NonNullable<ConfirmRequest["steps"]>;
  onDone: (ok: boolean) => void;
  okRef: RefObject<HTMLButtonElement | null>;
}) {
  const { locale, config } = useBisque();
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking the backdrop cancels; Escape does the same.
    <div className="bq-overlay" role="presentation" onClick={() => onDone(false)}>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: only keeps clicks inside the dialog from reaching the backdrop. */}
      <div className="bq-dialog" role="alertdialog" aria-modal="true" aria-labelledby="bq-confirm-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="bq-confirm-title" className="bq-dialog-title">
          {t(locale, "confirmPlan").replace("{n}", String(steps.length))} <span className="bq-muted">· {config.app}</span>
        </h2>
        {req.artifactTitle && <p className="bq-muted bq-small">{req.artifactTitle}</p>}
        <ol className="bq-confirm-list bq-plan">
          {steps.map((s, i) => {
            const keys = Object.keys(s.calls[0] ?? {});
            return (
              <li key={i}>
                <strong>
                  {s.label}
                  {s.calls.length > 1 ? ` × ${s.calls.length}` : ""}
                </strong>
                <ul className="bq-small">
                  {s.calls.slice(0, 3).map((c, j) => (
                    <li key={j}>{keys.map((k) => `${s.fields[k]?.label ?? k}: ${formatArg(c[k], s.fields[k]?.format, locale)}`).join(" · ")}</li>
                  ))}
                  {s.calls.length > 3 && <li className="bq-muted">… {s.calls.length - 3} more</li>}
                </ul>
              </li>
            );
          })}
        </ol>
        <p className="bq-muted bq-small">{t(locale, "planStops")}</p>
        <div className="bq-actions">
          <button type="button" className="bq-btn" onClick={() => onDone(false)}>
            {t(locale, "cancel")}
          </button>
          <button type="button" ref={okRef} className="bq-btn bq-primary" onClick={() => onDone(true)}>
            {t(locale, "confirmAll")}
          </button>
        </div>
      </div>
    </div>
  );
}

export function Toasts({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: number) => void }) {
  const { locale } = useBisque();
  if (!toasts.length) return null;
  return (
    <div className="bq-toasts" role="status" aria-live="polite">
      {toasts.map((x) => (
        <div key={x.id} className="bq-toast">
          <span>{x.text}</span>
          {x.undo && (
            <button
              type="button"
              className="bq-link"
              onClick={async () => {
                await x.undo!();
                onDismiss(x.id);
              }}
            >
              {t(locale, "undo")}
            </button>
          )}
          <button type="button" className="bq-link bq-muted" aria-label="Dismiss" onClick={() => onDismiss(x.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
