import { measureOf, testCondition, type Bucket, type Column, type Executor, type IR, type IRCondition, type QueryResult, type Row, type RunOptions } from "@bisquejs/ir";
import { evalExpr } from "./expr";
import { compareValues, runPipeline } from "./pipeline";
import type { HighlightRule, MetricFrom, MetricsSpec, SeriesSpec, Spec, Tone } from "./schema";

/**
 * What a view computes in the browser after its queries return: merged
 * queries, computed columns, highlight tones, calculator metrics and
 * what-if series. Everything here runs on rows the host already holds; none
 * of it crosses to the conductor.
 */

const ZEROABLE = new Set(["sum", "count", "countDistinct"]);
const keyOf = (r: Row, on: string[]) => JSON.stringify(on.map((k) => r[k] ?? null));
const compare = compareValues;

/** What the queries' own columns are: which add up (sums and counts) and which dates are periods. */
export function queryColumns(spec: Pick<Spec, "data" | "combine">): Record<string, Column> {
  const out: Record<string, Column> = {};
  for (const ir of [spec.data, ...(spec.combine ?? []).map((c) => c.data)] as IR[]) {
    for (const g of [...(ir.groupBy ?? []), ...(ir.select ?? [])]) {
      const b: Bucket | undefined = ir.bucket?.[g];
      out[g] ??= { type: b ? "date" : "unknown", nullable: true, ...(b ? { bucket: b } : {}) };
    }
    for (const raw of ir.measures ?? []) {
      const { agg, field } = measureOf(raw);
      out[raw.as] = { type: "number", nullable: true, measure: { agg, of: field } };
    }
  }
  return out;
}

/**
 * Merges each combined query into the main result by its key columns. Every
 * key from either side appears once; a sum or count a side has no row for
 * reads 0 (nothing was there to add up), anything else null.
 */
export function mergeResults(spec: Pick<Spec, "data" | "combine">, main: QueryResult, extra: QueryResult[], columns: Record<string, Column> = queryColumns(spec)): QueryResult {
  if (!spec.combine?.length) return main;
  const rows = main.rows.map((r) => ({ ...r }));
  spec.combine.forEach((cb, i) => {
    const res = extra[i];
    if (!res) return;
    const index = new Map(rows.map((r) => [keyOf(r, cb.on), r]));
    for (const r of res.rows) {
      const k = keyOf(r, cb.on);
      const hit = index.get(k);
      if (hit) Object.assign(hit, r);
      else {
        const fresh = { ...r };
        rows.push(fresh);
        index.set(k, fresh);
      }
    }
  });
  const queryCols = Object.entries(columns).filter(([, c]) => !c.derived);
  for (const r of rows) for (const [name, c] of queryCols) if (r[name] === undefined) r[name] = c.measure && ZEROABLE.has(c.measure.agg) ? 0 : null;
  const order = spec.data.orderBy ?? [];
  if (order.length)
    rows.sort((a, b) => {
      for (const [col, dir] of order) {
        const d = compare(a[col], b[col]);
        if (d) return dir === "desc" ? -d : d;
      }
      return 0;
    });
  return {
    rows,
    total: rows.length,
    truncated: main.truncated || extra.some((x) => x?.truncated),
    resolution: [...main.resolution, ...extra.flatMap((x) => x?.resolution ?? [])],
  };
}

/** Computed columns, then row steps (filter, group, sort, top, forecast). */
export function deriveRows(spec: Pick<Spec, "data" | "combine" | "derive" | "steps">, rows: Row[], params: Record<string, unknown>, today: string, locale = "en"): Row[] {
  return runPipeline(rows, spec, { params, today, locale, columns: queryColumns(spec) });
}

/**
 * Runs a view: its query and merged queries through the host's executor,
 * then the computed columns. The executor is the host's, so reads stay
 * inside what the host serves for this user.
 */
export async function runView(
  spec: Pick<Spec, "data" | "combine" | "derive" | "steps">,
  exec: Executor,
  opts: RunOptions & { columns?: Record<string, Column>; locale?: string },
): Promise<QueryResult> {
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const ro: RunOptions = { manifest: opts.manifest, params: opts.params, today };
  const [main, ...extra] = await Promise.all([exec.run(spec.data, ro), ...(spec.combine ?? []).map((c) => exec.run(c.data, ro))]);
  const merged = mergeResults(spec, main, extra);
  return { ...merged, rows: deriveRows(spec, merged.rows, opts.params ?? {}, today, opts.locale) };
}

function test(v: unknown, op: string, target: unknown): boolean {
  if (op === "=") return v === target || (v != null && target != null && String(v) === String(target));
  if (op === "!=") return !(v === target || (v != null && target != null && String(v) === String(target)));
  if (v == null || target == null) return false;
  const d = typeof v === "number" && typeof target === "number" ? v - target : String(v).localeCompare(String(target));
  return op === "<" ? d < 0 : op === "<=" ? d <= 0 : op === ">" ? d > 0 : d >= 0;
}

/** A highlight rule as conditions: `{ field, op, value }` is one comparison. */
export const ruleConds = (h: HighlightRule): IRCondition[] => ("when" in h ? h.when : [[h.field, h.op, h.value] as IRCondition]);

/** The tone of the first rule a row matches, if any. A rule that reads only empty optional params matches nothing. */
export function toneOf(row: Row, rules: HighlightRule[] | undefined, params: Record<string, unknown>, today: string): Tone | undefined {
  for (const h of rules ?? []) if (testCondition({ all: ruleConds(h) }, (f) => row[f], { params, today }) === true) return h.tone;
  return undefined;
}

export type MetricValue = { id: string; value: number | null; tone?: Tone };

/** One column of rows reduced to one number. `slope` is the straight-line change per row, in row order. */
export function reduceRows(rows: Row[], col: string, reduce: MetricFrom["reduce"] = "first"): number | null {
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  if (reduce === "first") return num(rows[0]?.[col]);
  if (reduce === "last") return num(rows[rows.length - 1]?.[col]);
  if (reduce === "count") return rows.filter((r) => r[col] != null).length;
  const vals = rows.map((r) => num(r[col]));
  const ns = vals.filter((v): v is number => v !== null);
  if (reduce === "slope") {
    const pts = vals.flatMap((v, i) => (v === null ? [] : [[i, v] as const]));
    if (pts.length < 2) return null;
    const mx = pts.reduce((a, p) => a + p[0], 0) / pts.length;
    const my = pts.reduce((a, p) => a + p[1], 0) / pts.length;
    const sxx = pts.reduce((a, p) => a + (p[0] - mx) ** 2, 0);
    return sxx ? Math.round((pts.reduce((a, p) => a + (p[0] - mx) * (p[1] - my), 0) / sxx) * 1e6) / 1e6 : null;
  }
  if (!ns.length) return reduce === "sum" ? 0 : null;
  if (reduce === "sum") return Math.round(ns.reduce((a, b) => a + b, 0) * 1e6) / 1e6;
  if (reduce === "avg") return Math.round((ns.reduce((a, b) => a + b, 0) / ns.length) * 1e6) / 1e6;
  return reduce === "min" ? Math.min(...ns) : Math.max(...ns);
}

/** Runs a metric's query (with its merges, computed columns and steps) through the host's executor and reduces it. */
export async function runMetricFrom(from: MetricFrom, exec: Executor, opts: RunOptions & { locale?: string }): Promise<number | null> {
  const res = await runView(from, exec, opts);
  return reduceRows(res.rows, from.col, from.reduce);
}

/**
 * Evaluates calculator cards in order; each can use the inputs and every
 * metric before it. Metrics that read data take their value from `fromData`
 * (by id), which the caller fills with `runMetricFrom`.
 */
export function evalMetrics(
  spec: MetricsSpec,
  scope: Record<string, number | null>,
  params: Record<string, unknown>,
  today: string,
  fromData: Record<string, number | null> = {},
): MetricValue[] {
  const env: Record<string, unknown> = { ...scope };
  return spec.items.map((it) => {
    const value = it.value ? evalExpr(it.value, { row: env, params, today }) : (fromData[it.id] ?? null);
    env[it.id] = value;
    const hit = value === null ? undefined : (it.highlight ?? []).find((h) => test(value, h.op, h.value));
    return { id: it.id, value, ...(hit ? { tone: hit.tone } : {}) };
  });
}

/**
 * The rows of a what-if series: `steps` evenly spaced values of x from
 * `from` to `to`, each line computed at every x. Empty when the range does
 * not compute (an input is missing or the range is empty).
 */
export function seriesRows(spec: SeriesSpec, scope: Record<string, number | null>, params: Record<string, unknown>, today: string): { rows: Row[]; mark: number | null } {
  const env = { row: scope as Record<string, unknown>, params, today };
  const from = evalExpr(spec.x.from, env);
  const to = evalExpr(spec.x.to, env);
  const mark = spec.mark ? evalExpr(spec.mark.at, env) : null;
  if (from === null || to === null || !(to > from)) return { rows: [], mark };
  const n = spec.x.steps;
  const rows: Row[] = [];
  for (let i = 0; i < n; i++) {
    const x = Math.round((from + ((to - from) * i) / (n - 1)) * 1e6) / 1e6;
    const row: Record<string, unknown> = { ...scope, x };
    for (const l of spec.lines) row[l.id] = evalExpr(l.value, { row, params, today });
    rows.push(Object.fromEntries([["x", x], ...spec.lines.map((l) => [l.id, row[l.id]])]));
  }
  return { rows, mark };
}
