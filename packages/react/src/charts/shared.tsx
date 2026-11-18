import { type KeyboardEvent, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { formatCell } from "../format";
import { t } from "../i18n";
import type { Column, Row } from "@bisque/ir";
import type { Spec } from "@bisque/spec";
import { localize } from "@bisque/spec";
import { inferFormat, type Fmt } from "../format";

/** What every catalog component receives, and the helpers they share. */
export type RendererProps<S extends Spec = Spec> = {
  spec: S;
  rows: Row[];
  /** For a number with `compare`: the rows of the same query one period earlier. */
  previous?: Row[];
  columns: Record<string, Column>;
  locale: string;
  defaultLocale: string;
  palette: string[];
  onItemClick?: (row: Row) => void;
  onEdit?: (row: Row, column: string, value: unknown) => Promise<boolean>;
  /** Runs the view's action; resolves false when the host refused or the call failed. */
  // biome-ignore lint/suspicious/noConfusingVoidType: action tables resolve with nothing; only forms report an outcome.
  onAction?: (rows: { row: Row; inputs: Record<string, unknown> }[]) => Promise<boolean | void>;
};

export const OTHER = "Other";
export const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);
export const label = (v: unknown) => (v == null || v === "" ? "—" : String(v));

export function colLabel(p: RendererProps, field: string, explicit?: Record<string, string>): string {
  if (explicit) return localize(explicit, p.locale, p.defaultLocale);
  const c = p.columns[field];
  return c?.label ?? (c?.measure ? field : field.split(".").pop()!.replace(/_/g, " "));
}

export function fmtOf(p: RendererProps, field: string, explicit?: Fmt): Fmt {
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

export type Col = {
  field: string;
  label?: Record<string, string>;
  format?: Fmt;
  highlight?: { op: "<" | "<=" | ">" | ">=" | "=" | "!="; value: number | string; tone: "good" | "bad" | "warn" }[];
  bar?: boolean;
};

/** The first highlight rule a value meets. Numbers compare as numbers, everything else as text. */
export function toneOf(v: unknown, rules: Col["highlight"]): "good" | "bad" | "warn" | undefined {
  if (v == null || !rules) return undefined;
  for (const r of rules) {
    const numeric = typeof r.value === "number";
    const a = numeric ? Number(v) : String(v);
    const b = numeric ? r.value : String(r.value);
    if (numeric && !Number.isFinite(a as number)) continue;
    const hit = r.op === "<" ? a < b : r.op === "<=" ? a <= b : r.op === ">" ? a > b : r.op === ">=" ? a >= b : r.op === "=" ? a === b : a !== b;
    if (hit) return r.tone;
  }
  return undefined;
}

export function isNumeric(p: RendererProps, c: Col) {
  const f = fmtOf(p, c.field, c.format);
  return f === "number" || f === "money" || f === "percent";
}

/**
 * How far a number is toward the target the user set: a bar and "82% of
 * target 50,000". Past 100% the bar stays full and the share says so.
 */
export function TargetProgress({
  value,
  target,
  fmt,
  locale,
  defaultLocale,
}: {
  value: unknown;
  target: { value: number; label?: Record<string, string> };
  fmt: Fmt;
  locale: string;
  defaultLocale: string;
}) {
  const v = num(value);
  const share = target.value ? (v / target.value) * 100 : 0;
  const name = target.label ? localize(target.label, locale, defaultLocale) : t(locale, "target");
  return (
    <div className="bq-progress">
      <div className="bq-progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.min(100, Math.max(0, share)))} aria-label={name}>
        <div className={`bq-progress-fill${share >= 100 ? " bq-done" : ""}`} style={{ width: `${Math.min(100, Math.max(0, share))}%` }} />
      </div>
      <span className="bq-muted bq-small">
        {Math.round(share)}% {target.label ? `· ${name}` : t(locale, "ofTarget")} {formatCell(target.value, fmt, locale)}
      </span>
    </div>
  );
}

/**
 * "▲ 12% vs previous month": the change from the previous period's value.
 * Percent values (42 is 42%) change in points, not in percent of a percent. A change
 * in the direction `better` names is good; the other way is bad. Nothing
 * to compare with (no row, not a number): the previous value says so.
 */
export function PeriodChange({
  value,
  previous,
  compare,
  fmt,
  locale,
  defaultLocale,
}: {
  value: unknown;
  previous: unknown;
  compare: { by: "day" | "week" | "month" | "quarter" | "year"; label?: Record<string, string>; better?: "up" | "down" };
  fmt: Fmt;
  locale: string;
  defaultLocale: string;
}) {
  const name = compare.label ? localize(compare.label, locale, defaultLocale) : t(locale, `vs_${compare.by}`);
  const was = typeof previous === "number" ? previous : previous == null || previous === "" ? null : Number(previous);
  if (was === null || !Number.isFinite(was))
    return (
      <div className="bq-delta bq-muted bq-small">
        {name}: {t(locale, "noPrevious")}
      </div>
    );
  const now = num(value);
  const diff = now - was;
  const dir = diff > 0 ? "up" : diff < 0 ? "down" : "flat";
  const tone = dir === "flat" ? "" : dir === (compare.better ?? "up") ? " bq-good" : " bq-bad";
  const arrow = dir === "up" ? "▲" : dir === "down" ? "▼" : "▬";
  const nf = (n: number, digits: number) => n.toLocaleString(locale, { maximumFractionDigits: digits });
  const change =
    fmt === "percent"
      ? `${nf(Math.abs(diff), 1)} ${t(locale, "points")}`
      : was === 0
        ? formatCell(Math.abs(diff), fmt, locale)
        : `${nf(Math.abs((diff / Math.abs(was)) * 100), Math.abs(diff / was) < 0.1 ? 1 : 0)}%`;
  return (
    <div className={`bq-delta bq-small${tone}`}>
      <span aria-hidden="true">{arrow}</span> <span className="bq-sr">{t(locale, dir === "up" ? "rose" : dir === "down" ? "fell" : "unchanged")} </span>
      {dir === "flat" ? t(locale, "unchanged") : change}{" "}
      <span className="bq-muted">
        {name} · {formatCell(was, fmt, locale)}
      </span>
    </div>
  );
}

/**
 * The width a chart should be drawn at: its container's, between `min` and
 * `max`, so text keeps its 12px size on a phone instead of shrinking with a
 * fixed drawing. Without a way to measure (tests, server rendering) it is `max`.
 */
export function useChartWidth(min = 300, max = 680): [RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(max);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const fit = (w: number) => setWidth(w > 0 ? Math.round(Math.max(min, Math.min(max, w))) : max);
    fit(el.getBoundingClientRect().width);
    const ro = new ResizeObserver((entries) => fit(entries[0]?.contentRect.width ?? 0));
    ro.observe(el);
    return () => ro.disconnect();
  }, [min, max]);
  return [ref, width];
}
