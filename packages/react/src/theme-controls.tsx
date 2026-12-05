import { useEffect, useState } from "react";
import { themeLabel } from "@crasi/bisque-contract";
import { themeValueOk } from "@crasi/bisque-spec";
import { useBisque } from "./provider";

/**
 * Controls for the contract's theme tokens, generated from their declared
 * types: a colour picker, an option list or a length field per token. The
 * same controls serve the theme card's Adjust panel and a host's own
 * settings page, so "change it by hand" and "change it by asking" cannot
 * offer different things. Only well-typed values reach `onChange`.
 */
export function ThemeControls({ values, onChange, only }: { values: Record<string, string>; onChange: (token: string, value: string) => void; only?: string[] }) {
  const { manifest } = useBisque();
  const tokens = Object.entries(manifest.theme ?? {}).filter(([k]) => !only || only.includes(k));
  if (!tokens.length) return null;
  return (
    <div className="bq-adjust" data-bisque-theme-controls="">
      {tokens.map(([k, t]) => {
        const label = themeLabel(manifest, k);
        const id = `bq-theme-${k}`;
        return (
          <label key={k} htmlFor={id} style={{ display: "contents" }}>
            <span>{label.charAt(0).toUpperCase() + label.slice(1)}</span>
            {Array.isArray(t) ? (
              <select id={id} value={values[k] ?? ""} onChange={(e) => onChange(k, e.target.value)}>
                {!values[k] && <option value="">Default</option>}
                {t.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            ) : t === "color" ? (
              <ColorField id={id} value={values[k] ?? ""} onCommit={(v) => themeValueOk(manifest, k, v) && onChange(k, v)} />
            ) : (
              <TextField id={id} value={values[k] ?? ""} placeholder="8px" onCommit={(v) => themeValueOk(manifest, k, v) && onChange(k, v)} />
            )}
          </label>
        );
      })}
    </div>
  );
}

function ColorField({ id, value, onCommit }: { id: string; value: string; onCommit: (v: string) => void }) {
  const hex6 = /^#[0-9a-f]{6}$/i.test(value) ? value : "#000000";
  return (
    <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
      <input type="color" aria-label={`${id} picker`} value={hex6} onChange={(e) => onCommit(e.target.value)} />
      <TextField id={id} value={value} placeholder="#0f5c8a" onCommit={onCommit} />
    </span>
  );
}

function TextField({ id, value, placeholder, onCommit }: { id: string; value: string; placeholder: string; onCommit: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <input
      id={id}
      type="text"
      value={text}
      placeholder={placeholder}
      maxLength={32}
      style={{ width: 96 }}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => onCommit(text.trim())}
      onKeyDown={(e) => e.key === "Enter" && onCommit(text.trim())}
    />
  );
}

/** Swatches for a token set: the colour tokens only. */
export function ThemeSwatches({ tokens }: { tokens: Record<string, string> }) {
  const { manifest } = useBisque();
  const colors = Object.entries(tokens).filter(([k, v]) => manifest.theme?.[k] === "color" && themeValueOk(manifest, k, v));
  if (!colors.length) return null;
  return (
    <div className="bq-legend" aria-hidden="true">
      {colors.map(([k, v]) => (
        <span key={k}>
          <i style={{ background: v }} />
          {themeLabel(manifest, k)}
        </span>
      ))}
    </div>
  );
}
