import { addDaysIso, type Column, type Executor, type QueryResult, type Row, type RunOptions } from "@bisquejs/ir";
import { evalExpr } from "./expr";
import type { HighlightRule, MetricsSpec, SeriesSpec, Spec, Tone } from "./schema";

/**
 * What a view computes in the browser after its queries return: merged
 * queries, computed columns, highlight tones, calculator metrics and
 * what-if series. Everything here runs on rows the host already holds; none
 * of it crosses to the conductor.
 */

const ZEROABLE = new Set(["sum", "count", "countDistinct"]);
const keyOf = (r: Row, on: string[]) => JSON.stringify(on.map((k) => r[k] ?? null));

function compare(a: unknown, b: unknown): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
}

/**
 * Merges each combined query into the main result by its key columns. Every
 * key from either side appears once; a sum or count a side has no row for
 * reads 0 (nothing was there to add up), anything else null.
 */
export function mergeResults(spec: Spec, main: QueryResult, extra: QueryResult[], columns: Record<string, Column>): QueryResult {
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

/** Adds each computed column to every row, in order, so later ones can use earlier ones. */
export function deriveRows(spec: Spec, rows: Row[], params: Record<string, unknown>, today: string): Row[] {
  if (!spec.derive?.length) return rows;
  return rows.map((r) => {
    const out = { ...r };
    for (const d of spec.derive!) out[d.as] = evalExpr(d.value, { row: out, params, today });
    return out;
  });
}

/**
 * Runs a view: its query and merged queries through the host's executor,
 * then the computed columns. The executor is the host's, so reads stay
 * inside what the host serves for this user.
 */
export async function runView(spec: Spec, exec: Executor, opts: RunOptions & { columns: Record<string, Column> }): Promise<QueryResult> {
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const ro: RunOptions = { manifest: opts.manifest, params: opts.params, today };
  const [main, ...extra] = await Promise.all([exec.run(spec.data, ro), ...(spec.combine ?? []).map((c) => exec.run(c.data, ro))]);
  const merged = mergeResults(spec, main, extra, opts.columns);
  return { ...merged, rows: deriveRows(spec, merged.rows, opts.params ?? {}, today) };
}

function test(v: unknown, op: HighlightRule["op"], target: unknown): boolean {
  if (op === "=") return v === target || (v != null && target != null && String(v) === String(target));
  if (op === "!=") return !(v === target || (v != null && target != null && String(v) === String(target)));
  if (v == null || target == null) return false;
  const d = typeof v === "number" && typeof target === "number" ? v - target : String(v).localeCompare(String(target));
  return op === "<" ? d < 0 : op === "<=" ? d <= 0 : op === ">" ? d > 0 : d >= 0;
}

/** The tone of the first rule a row matches, if any. */
export function toneOf(row: Row, rules: HighlightRule[] | undefined, params: Record<string, unknown>, today: string): Tone | undefined {
  for (const h of rules ?? []) {
    const raw = h.value;
    const target = raw && typeof raw === "object" ? ("param" in raw ? params[raw.param] : addDaysIso(today, raw.today)) : raw;
    if (test(row[h.field], h.op, target)) return h.tone;
  }
  return undefined;
}

export type MetricValue = { id: string; value: number | null; tone?: Tone };

/** Evaluates calculator cards in order; each can use the inputs and every metric before it. */
export function evalMetrics(spec: MetricsSpec, scope: Record<string, number | null>, params: Record<string, unknown>, today: string): MetricValue[] {
  const env: Record<string, unknown> = { ...scope };
  return spec.items.map((it) => {
    const value = evalExpr(it.value, { row: env, params, today });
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
