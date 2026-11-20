import { useId, useMemo, useState } from "react";
import type { Spec } from "@bisque/spec";
import { localize } from "@bisque/spec";
import { t } from "../i18n";
import { label, type RendererProps } from "./shared";

/**
 * An entry form: fields, one submit, one intent call through the host's
 * runner, so the intent's schema, the role and the confirm policy apply as
 * for any action. Select options come from the view's query; values the
 * user types are passed as they are and checked by the intent's schema.
 */
export function EntryForm(p: RendererProps<Extract<Spec, { component: "form" }>>) {
  const { fields, label: submit } = p.spec.encode;
  const initial = useMemo(() => Object.fromEntries(fields.map((f) => [f.name, f.default ?? ""])), [fields]);
  const [values, setValues] = useState<Record<string, unknown>>(initial);
  const [state, setState] = useState<"idle" | "busy" | "done" | "failed">("idle");
  const uid = useId();
  const loc = (x: Record<string, string>) => localize(x, p.locale, p.defaultLocale);
  const options = (f: (typeof fields)[number]) => {
    if (!f.options) return [];
    const seen = new Map<string, string>();
    for (const r of p.rows) {
      const v = r[f.options.value];
      if (v != null && !seen.has(String(v))) seen.set(String(v), label(r[f.options.label ?? f.options.value]));
    }
    return [...seen];
  };
  return (
    <form
      className="bq-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!p.onAction) return;
        setState("busy");
        // Numbers travel as numbers; an empty optional field is left out, so the intent's own defaults apply.
        const inputs = Object.fromEntries(fields.filter((f) => values[f.name] !== "").map((f) => [f.name, f.type === "number" ? Number(values[f.name]) : values[f.name]]));
        const ok = await p.onAction([{ row: {}, inputs }]);
        if (ok === false) setState("failed");
        else {
          setState("done");
          setValues(initial);
        }
      }}
    >
      {fields.map((f) => (
        <div key={f.name} className="bq-form-field">
          <label htmlFor={`${uid}-${f.name}`}>
            {loc(f.label)}
            {f.required ? " *" : ""}
          </label>
          {f.type === "select" ? (
            <select id={`${uid}-${f.name}`} required={f.required} value={String(values[f.name] ?? "")} onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}>
              <option value="">—</option>
              {options(f).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          ) : (
            <input
              id={`${uid}-${f.name}`}
              type={f.type}
              required={f.required}
              min={f.min}
              max={f.max}
              value={String(values[f.name] ?? "")}
              onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}
            />
          )}
        </div>
      ))}
      <div className="bq-actions">
        <button type="submit" className="bq-btn bq-primary" disabled={!p.onAction || state === "busy"}>
          {loc(submit)}
        </button>
        {state === "done" && (
          <span className="bq-muted bq-small" role="status">
            {t(p.locale, "formDone")}
          </span>
        )}
      </div>
    </form>
  );
}
