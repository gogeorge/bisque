import type { KeyboardEvent } from "react";
import type { Tone } from "@bisquejs/spec";
import { localize } from "@bisquejs/spec";
import { inferFormat, type Fmt } from "./format";
import type { RendererProps } from "./renderers";

/** Helpers shared by the SVG renderers. */

/** Tone colours as CSS variables a host can set; the spec only ever names the tone. */
export const TONE_FILL: Record<Tone, string> = { bad: "var(--bq-bad, #c0392b)", warn: "var(--bq-warn, #b7791f)", good: "var(--bq-good, #2f855a)" };
export const toneClass = (t: Tone | undefined) => (t ? ` bq-tone-${t}` : "");

export const OTHER = "Other";
export const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);
export const label = (v: unknown) => (v == null || v === "" ? "—" : String(v));

export function colLabel(p: Pick<RendererProps, "columns" | "locale" | "defaultLocale">, field: string, explicit?: Record<string, string>): string {
  if (explicit) return localize(explicit, p.locale, p.defaultLocale);
  const c = p.columns[field];
  return c?.label ?? (c?.measure ? field.replace(/_/g, " ") : field.split(".").pop()!.replace(/_/g, " "));
}

export function fmtOf(p: Pick<RendererProps, "columns">, field: string, explicit?: Fmt): Fmt {
  return explicit ?? inferFormat(p.columns[field]);
}

export function truncate(s: string, n: number) {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

/** Makes a chart mark a keyboard-reachable control when it has a click action, and leaves it inert otherwise. */
export function clickProps(onClick: (() => void) | undefined) {
  if (!onClick) return {};
  return {
    className: "bq-clickable",
    role: "button",
    tabIndex: 0,
    onClick,
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      onClick();
    },
  };
}

export function niceMax(v: number): number {
  if (v <= 0) return 1;
  const e = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * e).find((x) => x >= v)!;
}

/** A nice axis range that includes zero and every value. */
export function niceRange(values: number[]): { lo: number; hi: number } {
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  return { lo: min < 0 ? -niceMax(-min) : 0, hi: max > 0 ? niceMax(max) : min < 0 ? 0 : 1 };
}
