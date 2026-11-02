import type { ContractManifest } from "@bisque/contract";

/**
 * Theme tokens (Θ): names to typed values, never CSS text (P6, Invariant 7).
 * A value that does not match its declared type is dropped, so nothing a
 * user or artifact supplies can become a selector, a URL or a property.
 */
const COLOR = /^(#[0-9a-f]{3,4}|#[0-9a-f]{6}|#[0-9a-f]{8}|(rgb|hsl)a?\(\s*[\d.]+%?\s*,?\s*[\d.]+%?\s*,?\s*[\d.]+%?\s*([,/]\s*[\d.]+%?\s*)?\))$/i;
const LENGTH = /^\d{1,3}(\.\d{1,2})?(px|rem|em)$/;

export function themeVars(m: ContractManifest, values: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, v] of Object.entries(values ?? {})) {
    const t = m.theme[name];
    if (!t || typeof v !== "string") continue;
    const ok = t === "color" ? COLOR.test(v) : t === "length" ? LENGTH.test(v) : Array.isArray(t) && t.includes(v);
    if (!ok) continue;
    out[`--bq-${name.replace(/[^a-z0-9-]/gi, "")}`] = name === "font" ? FONT_STACKS[v] ?? FONT_STACKS.sans : v;
  }
  return out;
}

const FONT_STACKS: Record<string, string> = {
  sans: "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  mono: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
  serif: "ui-serif, Georgia, serif",
};

/** Categorical palette for series. Hosts may replace it with their chart palette (S7). */
export const DEFAULT_PALETTE = ["#2f6fdb", "#e2843a", "#2a9d78", "#c2477b", "#7a5bd6", "#b58b16", "#3a8fb7", "#9a5b3f"];

export function safePalette(p: string[] | undefined): string[] {
  const ok = (p ?? []).filter((c) => COLOR.test(c));
  return ok.length >= 3 ? ok : DEFAULT_PALETTE;
}
