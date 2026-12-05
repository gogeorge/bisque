import type { ContractManifest } from "@crasi/bisque-contract";
import { THEME_COLOR, THEME_LENGTH, themeValueOk } from "@crasi/bisque-spec";

/**
 * Theme tokens (Θ): names to typed values, never CSS text (P6, Invariant 7).
 * A value that does not match its declared type is dropped, so nothing a
 * user or artifact supplies can become a selector, a URL or a property.
 */
export function themeVars(m: ContractManifest, values: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, v] of Object.entries(values ?? {})) {
    if (!themeValueOk(m, name, v)) continue;
    out[`--bq-${name.replace(/[^a-z0-9-]/gi, "")}`] = name === "font" ? (FONT_STACKS[v] ?? FONT_STACKS.sans) : v;
  }
  return out;
}

/**
 * Variables for Bisque's own chrome (cards, composer, dialogs), separate
 * from the contract's theme tokens, which are the host's and may use the
 * same names for other things. Same rule: typed values or nothing.
 */
export type ChromeTheme = { accent?: string; surface?: string; ink?: string; radius?: string; font?: "sans" | "mono" | "serif" };

export function chromeVars(c: ChromeTheme): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ["accent", "surface", "ink"] as const) if (c[k] && THEME_COLOR.test(c[k]!)) out[`--bq-${k}`] = c[k]!;
  if (c.radius && THEME_LENGTH.test(c.radius)) out["--bq-radius"] = c.radius;
  if (c.font && FONT_STACKS[c.font]) out["--bq-font"] = FONT_STACKS[c.font];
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
  const ok = (p ?? []).filter((c) => THEME_COLOR.test(c));
  return ok.length >= 3 ? ok : DEFAULT_PALETTE;
}
