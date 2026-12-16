import { z } from "zod";
import { problem, type Problem } from "@bisquejs/core";
import {
  aggregate,
  BUCKETS,
  bucketDate,
  COND_MAX_DEPTH,
  COND_MAX_LEAVES,
  Condition,
  isLeaf,
  Measure,
  measureOf,
  OrderKey,
  testConditions,
  type Bucket,
  type Column,
  type IRCond,
  type IRCondition,
  type IRScalar,
  type IRValue,
  type Row,
} from "@bisquejs/ir";
import { checkExpr, describeExpr, evalExpr, ExprSchema } from "./expr";
import { FORECAST_MAX_POINTS, FORECAST_METHODS, forecastSeries, seasonOf, type ForecastFit, type ForecastMethod } from "./forecast";
import { Format, Label, localize } from "./labels";

/**
 * What a view does to its rows in the browser, after the queries return and
 * before anything renders: computed columns and an ordered list of steps.
 * Like the query IR it is data with a fixed vocabulary and bounded sizes. It
 * sees only rows the host already returned, so it cannot widen a read, and
 * it cannot write.
 *
 *   derive   formulas, window columns (previous period, same period last
 *            year, running and moving totals, rank, share, trend) and labels
 *   steps    filter · group · sort · top (with an "Other" row) · forecast · derive
 */

const Ident = z
  .string()
  .regex(/^[A-Za-z_]\w*$/)
  .max(40);
const Col = z.string().min(1).max(80);

export const WINDOW_FNS = ["prev", "next", "shift", "running", "moving", "rank", "share", "trend"] as const;
export type WindowFn = (typeof WINDOW_FNS)[number];
export const WINDOW_AGGS = ["sum", "avg", "min", "max", "count"] as const;

/** A partition key: a column, or a date column taken by calendar period (`{ col, bucket: "year" }` restarts every year). */
const PartKey = z.union([Col, z.object({ col: Col, bucket: z.enum(BUCKETS) }).strict()]);

/**
 * A value read across rows, within each partition:
 *   prev / next   the value `n` rows before / after, in `order`
 *   shift         the value at the row whose `by.along` date is this row's moved by an offset (same month last year)
 *   running       a running total (or `agg`) in `order`
 *   moving        `agg` (avg by default) over the last `n` rows, empty until there are `n`
 *   rank          1 for the largest `of` (smallest with `desc: false`); ties share a rank
 *   share         `of` as a % of the partition's total
 *   trend         the straight-line fit of `of` over the rows in `order`
 */
export const WindowSchema = z
  .object({
    fn: z.enum(WINDOW_FNS),
    of: Col,
    order: Col.optional(),
    desc: z.boolean().optional(),
    partition: z.array(PartKey).max(3).optional(),
    n: z.number().int().min(1).max(60).optional(),
    agg: z.enum(WINDOW_AGGS).optional(),
    by: z
      .object({
        along: Col,
        days: z.number().int().min(-3660).max(3660).optional(),
        months: z.number().int().min(-240).max(240).optional(),
        years: z.number().int().min(-20).max(20).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type WindowDef = z.infer<typeof WindowSchema>;

const FormulaCol = z.object({ as: Ident, value: ExprSchema, label: Label.optional(), format: Format.optional() }).strict();
const WindowCol = z.object({ as: Ident, window: WindowSchema, label: Label.optional(), format: Format.optional() }).strict();
/** A text label chosen by conditions on the row: the first case that holds, else `else` (or empty). */
const CaseCol = z
  .object({
    as: Ident,
    cases: z
      .array(z.object({ when: z.array(Condition).min(1).max(6), then: Label }).strict())
      .min(1)
      .max(8),
    else: Label.optional(),
    label: Label.optional(),
  })
  .strict();

/** A computed column: a formula, a window value or a label. */
export const DeriveSchema = z.union([FormulaCol, WindowCol, CaseCol]);
export type Derive = z.infer<typeof DeriveSchema>;

export const StepSchema = z.union([
  z.object({ derive: z.array(DeriveSchema).min(1).max(8) }).strict(),
  /** Keep rows where every condition holds; conditions read any column, computed ones included. */
  z.object({ filter: z.array(Condition).min(1).max(8) }).strict(),
  /** Group the rows again, by columns (dates by period) and measures over columns. */
  z
    .object({
      group: z
        .object({
          by: z.array(Col).max(4),
          bucket: z.record(Col, z.enum(BUCKETS)).optional(),
          measures: z.array(Measure).min(1).max(8),
        })
        .strict(),
    })
    .strict(),
  z.object({ sort: z.array(OrderKey).min(1).max(4) }).strict(),
  /** Keep the first `n` rows; `rest` folds the others into one row labelled in `into`, with totals added up. */
  z
    .object({
      top: z
        .object({
          n: z.number().int().min(1).max(500),
          rest: z.object({ into: Col, label: Label }).strict().optional(),
        })
        .strict(),
    })
    .strict(),
  /**
   * Add `periods` rows after the last period of `along`, with `cols`
   * forecast (see forecast.ts); `flag` is 1 on those rows. With `range`,
   * each col gets `<col>_low` and `<col>_high`: where the value should fall
   * with that probability.
   */
  z
    .object({
      forecast: z
        .object({
          along: Col,
          periods: z.number().int().min(1).max(24),
          cols: z.array(Col).min(1).max(4),
          flag: Ident,
          /** auto (default) picks the model that best predicts recent periods held back. */
          method: z.enum(FORECAST_METHODS).optional(),
          /** Periods in a repeating pattern; defaults from the period (12 months, 4 quarters, 52 weeks, 7 days). */
          season: z.number().int().min(2).max(52).optional(),
          /** Probability in % for the low–high range; 0 for none. Default 80. */
          range: z.number().int().min(0).max(99).optional(),
        })
        .strict(),
    })
    .strict(),
]);
export type Step = z.infer<typeof StepSchema>;
export const STEPS_MAX = 6;

export type Pipeline = { derive?: Derive[]; steps?: Step[] };

/** Names of the columns a pipeline adds: computed columns, regrouped measures and forecast flags. Names from the spec, never values. */
export function pipelineNames(p: Pipeline): string[] {
  const out = (p.derive ?? []).map((d) => d.as);
  for (const s of p.steps ?? []) {
    if ("derive" in s) out.push(...s.derive.map((d) => d.as));
    if ("group" in s) out.push(...s.group.measures.map((x) => x.as));
    if ("forecast" in s) out.push(s.forecast.flag, ...forecastBands(s.forecast).flatMap((b) => [b.low, b.high]));
  }
  return out;
}

/** The range columns a forecast step adds, per forecast column. */
export function forecastBands(f: { cols: string[]; range?: number }): { col: string; low: string; high: string }[] {
  return f.range === 0 ? [] : f.cols.map((col) => ({ col, low: `${col}_low`, high: `${col}_high` }));
}

const stepKind = (s: Step) => Object.keys(s)[0] as "derive" | "filter" | "group" | "sort" | "top" | "forecast";

// ---------------------------------------------------------------------------
// Checking

const ORDERED = ["number", "date", "datetime", "string", "enum"];
const ADDITIVE = new Set(["sum", "count"]);

/** Param name → type as the validator sees it ("range" for a date range). */
export type ParamTypes = Record<string, string>;

/** Row conditions: like the query's, but over the view's own columns, and without `match`. */
export function checkRowConds(conds: readonly IRCondition[], columns: Record<string, Column>, params: ParamTypes, path: string): Problem[] {
  const P: Problem[] = [];
  let leaves = 0;
  const leaf = (c: IRCond, p: string) => {
    leaves++;
    const col = columns[c[0]];
    if (!col) return void P.push(problem(`${p}.0`, "encode", `"${c[0]}" is not a column here (columns: ${Object.keys(columns).join(", ") || "none"})`));
    const op = c[1];
    if (op === "isNull" || op === "notNull") return;
    if (op === "match") return void P.push(problem(`${p}.1`, "type", "match is for the query's where; use =, in or contains on a view's columns"));
    if (["<", "<=", ">", ">="].includes(op) && !ORDERED.includes(col.type)) P.push(problem(`${p}.1`, "type", `${c[0]} is ${col.type} and cannot be compared with ${op}`));
    if ((op === "contains" || op === "notContains") && col.type !== "string" && col.type !== "enum") P.push(problem(`${p}.1`, "type", `${op} works on text columns`));
    const v = c[2] as IRValue;
    if ((op === "in" || op === "notIn") !== Array.isArray(v)) P.push(problem(`${p}.2`, "type", op === "in" || op === "notIn" ? `${op} takes a list` : `${op} takes one value`));
    for (const s of Array.isArray(v) ? v : [v]) {
      if (s && typeof s === "object" && "param" in s) {
        const t = params[s.param];
        if (!t) P.push(problem(`${p}.2`, "unknown_param", `param "${s.param}" is not declared`));
        else if (t === "range" && !s.part) P.push(problem(`${p}.2`, "type", `param "${s.param}" is a date range; read one end with "part"`));
      } else if (s && typeof s === "object" && "today" in s) {
        if (col.type !== "date" && col.type !== "datetime") P.push(problem(`${p}.2`, "type", "{today: n} compares only with date columns"));
      } else if (s !== null && col.type === "number" && typeof s !== "number" && op !== "contains" && op !== "notContains")
        P.push(problem(`${p}.2`, "type", `${c[0]} is a number`));
    }
  };
  const walk = (c: IRCondition, p: string, depth: number) => {
    if (isLeaf(c)) return leaf(c, p);
    if (depth >= COND_MAX_DEPTH) return void P.push(problem(p, "schema", `any/all groups nest at most ${COND_MAX_DEPTH} deep`));
    const key = "any" in c ? "any" : "all";
    (c as Record<string, IRCondition[]>)[key].forEach((x, i) => walk(x, `${p}.${key}.${i}`, depth + 1));
  };
  conds.forEach((c, i) => walk(c, `${path}.${i}`, 0));
  if (leaves > COND_MAX_LEAVES) P.push(problem(path, "schema", `at most ${COND_MAX_LEAVES} comparisons in one condition list`));
  return P;
}

const partCol = (k: z.infer<typeof PartKey>) => (typeof k === "string" ? k : k.col);

/** Checks computed columns in order, adding each to `columns`. */
export function checkDerive(items: readonly Derive[], columns: Record<string, Column>, params: ParamTypes, path: string, locale: string): Problem[] {
  const P: Problem[] = [];
  const label = (d: Derive) => (d.label ? { label: localize(d.label, locale, locale) } : {});
  items.forEach((d, i) => {
    const at = `${path}.${i}`;
    if (columns[d.as]) return void P.push(problem(`${at}.as`, "schema", `"${d.as}" is already a column`));
    if ("value" in d) {
      P.push(...checkExpr(d.value, { columns, params }, `${at}.value`));
      columns[d.as] = { type: "number", nullable: true, derived: true, ...label(d), ...(d.format ? { format: d.format } : {}) };
      return;
    }
    if ("cases" in d) {
      d.cases.forEach((c, j) => P.push(...checkRowConds(c.when, columns, params, `${at}.cases.${j}.when`)));
      columns[d.as] = { type: "string", nullable: !d.else, derived: true, ...label(d), format: "text" };
      return;
    }
    const w = d.window;
    const wp = `${at}.window`;
    const need = (name: string | undefined, p: string, types?: string[]) => {
      if (name === undefined) return undefined;
      const c = columns[name];
      if (!c) P.push(problem(p, "encode", `"${name}" is not a column here (columns: ${Object.keys(columns).join(", ") || "none"})`));
      else if (types && !types.includes(c.type)) P.push(problem(p, "type", `"${name}" is ${c.type}; ${w.fn} needs ${types.join(" or ")}`));
      return c;
    };
    const keeps = w.fn === "prev" || w.fn === "next" || w.fn === "shift";
    const of = need(w.of, `${wp}.of`, keeps ? undefined : w.fn === "rank" ? ORDERED : ["number"]);
    need(w.order, `${wp}.order`, ORDERED);
    (w.partition ?? []).forEach((k, j) => {
      const c = need(partCol(k), `${wp}.partition.${j}`);
      if (c && typeof k !== "string" && c.type !== "date" && c.type !== "datetime") P.push(problem(`${wp}.partition.${j}`, "type", "only date columns are taken by period"));
    });
    if (w.fn === "shift") {
      if (!w.by) P.push(problem(`${wp}.by`, "schema", 'shift needs "by": { "along": <date column>, "months" | "years" | "days": n }'));
      else {
        need(w.by.along, `${wp}.by.along`, ["date", "datetime"]);
        if (!w.by.days && !w.by.months && !w.by.years) P.push(problem(`${wp}.by`, "schema", "shift by some days, months or years"));
      }
    } else if (w.by) P.push(problem(`${wp}.by`, "schema", "only shift takes by"));
    if (w.agg && w.fn !== "running" && w.fn !== "moving") P.push(problem(`${wp}.agg`, "schema", "agg is for running and moving"));
    if (w.n !== undefined && !["prev", "next", "moving"].includes(w.fn)) P.push(problem(`${wp}.n`, "schema", "n is for prev, next and moving"));
    if (w.fn === "moving" && !w.n) P.push(problem(`${wp}.n`, "schema", "moving needs n, the number of rows to take together"));
    columns[d.as] = {
      type: keeps && of ? of.type : "number",
      nullable: true,
      derived: true,
      ...label(d),
      ...(d.format ? { format: d.format } : keeps && of?.format ? { format: of.format } : w.fn === "share" ? { format: "percent" as const } : {}),
      ...(keeps && of?.bucket ? { bucket: of.bucket } : {}),
    };
  });
  return P;
}

/** Checks the steps in order and returns the columns after the last one. */
export function checkSteps(
  steps: readonly Step[],
  start: Record<string, Column>,
  params: ParamTypes,
  path: string,
  locale: string,
): { columns: Record<string, Column>; problems: Problem[] } {
  const P: Problem[] = [];
  let columns: Record<string, Column> = { ...start };
  if (steps.length > STEPS_MAX) P.push(problem(path, "schema", `at most ${STEPS_MAX} steps`));
  const has = (name: string, p: string, types?: string[]) => {
    const c = columns[name];
    if (!c) P.push(problem(p, "encode", `"${name}" is not a column here (columns: ${Object.keys(columns).join(", ") || "none"})`));
    else if (types && !types.includes(c.type)) P.push(problem(p, "type", `"${name}" is ${c.type}; it must be ${types.join(" or ")}`));
    return c;
  };
  steps.forEach((s, i) => {
    const at = `${path}.${i}`;
    if ("derive" in s) P.push(...checkDerive(s.derive, columns, params, `${at}.derive`, locale));
    else if ("filter" in s) P.push(...checkRowConds(s.filter, columns, params, `${at}.filter`));
    else if ("sort" in s) s.sort.forEach(([c], j) => has(c, `${at}.sort.${j}.0`));
    else if ("top" in s) {
      if (s.top.rest) has(s.top.rest.into, `${at}.top.rest.into`, ["string", "enum"]);
    } else if ("forecast" in s) {
      const f = s.forecast;
      const along = has(f.along, `${at}.forecast.along`, ["date"]);
      if (along && !along.bucket) P.push(problem(`${at}.forecast.along`, "type", `forecast steps along a column grouped by period; bucket ${f.along} by month, quarter…`));
      f.cols.forEach((c, j) => has(c, `${at}.forecast.cols.${j}`, ["number"]));
      if (f.method === "seasonal" && !f.season && !seasonOf(along?.bucket))
        P.push(
          problem(
            `${at}.forecast.season`,
            "schema",
            `${f.along} is grouped by ${along?.bucket ?? "a period"}, which has no repeating pattern: give season, or use method auto, linear or trend`,
          ),
        );
      if (columns[f.flag]) P.push(problem(`${at}.forecast.flag`, "schema", `"${f.flag}" is already a column`));
      else columns[f.flag] = { type: "number", nullable: false, derived: true, label: "forecast" };
      for (const b of forecastBands(f)) {
        const base = columns[b.col];
        for (const [name, word] of [
          [b.low, "low"],
          [b.high, "high"],
        ] as const) {
          if (columns[name]) P.push(problem(`${at}.forecast.range`, "schema", `"${name}" is already a column; rename ${b.col} or set range to 0`));
          else
            columns[name] = {
              type: "number",
              nullable: true,
              derived: true,
              label: `${base?.label ?? b.col.replace(/_/g, " ")}, ${word}`,
              ...(base?.unit ? { unit: base.unit } : {}),
            };
        }
      }
    } else {
      const g = s.group;
      const out: Record<string, Column> = {};
      g.by.forEach((b, j) => {
        const c = has(b, `${at}.group.by.${j}`);
        if (c) out[b] = { ...c };
      });
      for (const [name, period] of Object.entries(g.bucket ?? {})) {
        if (!out[name]) P.push(problem(`${at}.group.bucket.${name}`, "encode", "bucket names a column of by"));
        else if (out[name].type !== "date" && out[name].type !== "datetime") P.push(problem(`${at}.group.bucket.${name}`, "type", `${name} is not a date`));
        else out[name] = { ...out[name], type: "date", bucket: period };
      }
      g.measures.forEach((raw, j) => {
        const { agg, field, as, where } = measureOf(raw);
        const mp = `${at}.group.measures.${j}`;
        if (out[as]) P.push(problem(`${mp}.as`, "schema", `"${as}" is already a column`));
        if (where) P.push(...checkRowConds(where, columns, params, `${mp}.where`));
        if (agg === "count" && field === "*") {
          out[as] = { type: "number", nullable: false, measure: { agg, of: "*" } };
          return;
        }
        const c = has(field, `${mp}.${agg}`, agg === "count" || agg === "countDistinct" ? undefined : agg === "min" || agg === "max" ? ORDERED : ["number"]);
        out[as] = {
          type: agg === "min" || agg === "max" ? (c?.type ?? "number") : "number",
          nullable: agg !== "sum" && agg !== "count" && agg !== "countDistinct",
          measure: { agg, of: field },
          ...(c?.format && agg !== "count" && agg !== "countDistinct" ? { format: c.format } : {}),
          ...(c?.unit && agg !== "count" && agg !== "countDistinct" ? { unit: c.unit } : {}),
        };
      });
      columns = out;
    }
  });
  return { columns, problems: P };
}

/** Checks a whole pipeline over the query's columns. */
export function checkPipeline(
  p: Pipeline,
  start: Record<string, Column>,
  params: ParamTypes,
  path: string,
  locale: string,
): { columns: Record<string, Column>; problems: Problem[] } {
  const columns = { ...start };
  const problems = checkDerive(p.derive ?? [], columns, params, `${path}.derive`, locale);
  const s = checkSteps(p.steps ?? [], columns, params, `${path}.steps`, locale);
  return { columns: s.columns, problems: [...problems, ...s.problems] };
}

// ---------------------------------------------------------------------------
// Running

export type PipelineEnv = {
  params: Record<string, unknown>;
  today: string;
  locale: string;
  /** The columns the rows start with (from validation), for which totals add up and which dates are periods. */
  columns?: Record<string, Column>;
};

const clean = (n: number) => Math.round(n * 1e6) / 1e6;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function compareValues(a: unknown, b: unknown): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
}

const ctxOf = (env: PipelineEnv) => ({ params: env.params, today: env.today });

/** Moves an ISO date by days, months and years (month ends clamp: 31 Jan + 1 month is 28/29 Feb). */
export function shiftDate(iso: unknown, by: { days?: number; months?: number; years?: number }): string | null {
  if (typeof iso !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return null;
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  const months = m - 1 + (by.months ?? 0) + 12 * (by.years ?? 0);
  const year = y + Math.floor(months / 12);
  const month = ((months % 12) + 12) % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const t = new Date(Date.UTC(year, month, Math.min(d, last)));
  t.setUTCDate(t.getUTCDate() + (by.days ?? 0));
  return t.toISOString().slice(0, 10);
}

function partitions(rows: Row[], keys: WindowDef["partition"]): Row[][] {
  if (!keys?.length) return [rows];
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const k = JSON.stringify(keys.map((x) => (typeof x === "string" ? (r[x] ?? null) : bucketDate(r[x.col], x.bucket))));
    const g = groups.get(k);
    if (g) g.push(r);
    else groups.set(k, [r]);
  }
  return [...groups.values()];
}

function aggOf(agg: string, vals: (number | null)[]): number | null {
  const ns = vals.filter((v): v is number => v !== null);
  if (agg === "count") return ns.length;
  if (!ns.length) return agg === "sum" ? 0 : null;
  if (agg === "sum") return clean(ns.reduce((a, b) => a + b, 0));
  if (agg === "avg") return clean(ns.reduce((a, b) => a + b, 0) / ns.length);
  return agg === "min" ? Math.min(...ns) : Math.max(...ns);
}

/** Least-squares line through (x, y) points; null with fewer than two. */
function fit(points: [number, number][]): { a: number; b: number } | null {
  if (points.length < 2) return null;
  const n = points.length;
  const mx = points.reduce((s, p) => s + p[0], 0) / n;
  const my = points.reduce((s, p) => s + p[1], 0) / n;
  const sxx = points.reduce((s, p) => s + (p[0] - mx) ** 2, 0);
  if (sxx === 0) return null;
  const b = points.reduce((s, p) => s + (p[0] - mx) * (p[1] - my), 0) / sxx;
  return { a: my - b * mx, b };
}

/** Writes one window column onto rows (rows are copies, so this mutates them). */
function applyWindow(rows: Row[], as: string, w: WindowDef) {
  for (const part of partitions(rows, w.partition)) {
    if (w.fn === "shift") {
      const by = w.by!;
      const others = (w.partition ?? []).map((x) => (typeof x === "string" ? x : x.col));
      const keyOf = (r: Row, date: unknown) => JSON.stringify([date, ...others.map((o) => r[o] ?? null)]);
      const index = new Map(part.map((r) => [keyOf(r, typeof r[by.along] === "string" ? String(r[by.along]).slice(0, 10) : null), r]));
      for (const r of part) {
        const target = shiftDate(r[by.along], by);
        r[as] = target ? (index.get(keyOf(r, target))?.[w.of] ?? null) : null;
      }
      continue;
    }
    if (w.fn === "share") {
      const total = aggOf(
        "sum",
        part.map((r) => num(r[w.of])),
      );
      for (const r of part) {
        const v = num(r[w.of]);
        r[as] = v === null || !total ? null : clean((v / total) * 100);
      }
      continue;
    }
    if (w.fn === "rank") {
      const desc = w.desc !== false;
      const sorted = part.filter((r) => r[w.of] != null).sort((a, b) => (desc ? -1 : 1) * compareValues(a[w.of], b[w.of]));
      sorted.forEach((r, i) => {
        r[as] = i > 0 && compareValues(sorted[i - 1][w.of], r[w.of]) === 0 ? sorted[i - 1][as] : i + 1;
      });
      for (const r of part) if (r[w.of] == null) r[as] = null;
      continue;
    }
    const ordered = w.order ? [...part].sort((a, b) => (w.desc ? -1 : 1) * compareValues(a[w.order!], b[w.order!])) : part;
    const vals = ordered.map((r) => r[w.of]);
    const n = w.n ?? 1;
    if (w.fn === "prev" || w.fn === "next") {
      ordered.forEach((r, i) => {
        const j = w.fn === "prev" ? i - n : i + n;
        r[as] = j >= 0 && j < vals.length ? (vals[j] ?? null) : null;
      });
    } else if (w.fn === "running") {
      ordered.forEach((r, i) => {
        r[as] = aggOf(w.agg ?? "sum", vals.slice(0, i + 1).map(num));
      });
    } else if (w.fn === "moving") {
      ordered.forEach((r, i) => {
        r[as] = i + 1 < n ? null : aggOf(w.agg ?? "avg", vals.slice(i + 1 - n, i + 1).map(num));
      });
    } else if (w.fn === "trend") {
      const line = fit(vals.flatMap((v, i) => (num(v) === null ? [] : [[i, num(v)!] as [number, number]])));
      ordered.forEach((r, i) => {
        r[as] = line ? clean(line.a + line.b * i) : null;
      });
    }
  }
}

/** Adds computed columns to every row, in order: later ones can use earlier ones. */
export function deriveAll(rows: Row[], items: readonly Derive[] | undefined, env: PipelineEnv): Row[] {
  if (!items?.length) return rows;
  const out = rows.map((r) => ({ ...r }));
  for (const d of items) {
    if ("window" in d) applyWindow(out, d.as, d.window);
    else if ("cases" in d) {
      for (const r of out) {
        const hit = d.cases.find((c) => testConditions(c.when, (f) => r[f], ctxOf(env)));
        r[d.as] = hit ? localize(hit.then, env.locale, env.locale) : d.else ? localize(d.else, env.locale, env.locale) : null;
      }
    } else for (const r of out) r[d.as] = evalExpr(d.value, { row: r, params: env.params, today: env.today });
  }
  return out;
}

const PERIOD_MONTHS: Partial<Record<Bucket, number>> = { month: 1, quarter: 3, year: 12 };

/** A period's position on a line (months since year 0 for month-based periods, weeks or days otherwise). */
function periodIndex(iso: string, period: Bucket): number {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  const months = PERIOD_MONTHS[period];
  if (months) return (y * 12 + (m - 1)) / months;
  const days = Date.UTC(y, m - 1, d) / 86_400_000;
  return period === "week" ? days / 7 : days;
}
function addPeriods(iso: string, period: Bucket, k: number): string {
  const months = PERIOD_MONTHS[period];
  return months ? shiftDate(iso, { months: months * k })! : shiftDate(iso, { days: (period === "week" ? 7 : 1) * k })!;
}

/**
 * The fitted forecast of each column over rows sorted by `along`: one value
 * per period from the first to the last, empty periods read as 0 for totals
 * (no rows means nothing was sold) and as gaps for anything else.
 */
export function forecastAlong(
  dated: Row[],
  f: { along: string; cols: string[]; periods: number; method?: ForecastMethod; season?: number; range?: number },
  period: Bucket,
  additive: ReadonlySet<string> = new Set(),
): Record<string, ForecastFit | null> {
  const first = Math.round(periodIndex(String(dated[0][f.along]), period));
  const last = Math.round(periodIndex(String(dated[dated.length - 1][f.along]), period));
  const size = Math.min(last - first + 1, 5000);
  const out: Record<string, ForecastFit | null> = {};
  for (const c of f.cols) {
    const series: (number | null)[] = new Array(size).fill(additive.has(c) ? 0 : null);
    for (const r of dated) {
      const i = Math.round(periodIndex(String(r[f.along]), period)) - first;
      const v = num(r[c]);
      if (i >= 0 && i < size && v !== null) series[i] = additive.has(c) ? ((series[i] as number) ?? 0) + v : v;
    }
    out[c] = forecastSeries(series.slice(-FORECAST_MAX_POINTS), { periods: f.periods, method: f.method, season: f.season ?? seasonOf(period), range: f.range ?? 80 });
  }
  return out;
}

/** Runs the steps in order. */
export function runSteps(input: Row[], steps: readonly Step[] | undefined, env: PipelineEnv): Row[] {
  if (!steps?.length) return input;
  let rows = input;
  // Which columns add up (sums and counts) and which dates are periods, as the steps change them.
  let additive = new Set(Object.entries(env.columns ?? {}).flatMap(([k, c]) => (c.measure && ADDITIVE.has(c.measure.agg) ? [k] : [])));
  let periods: Record<string, Bucket> = Object.fromEntries(Object.entries(env.columns ?? {}).flatMap(([k, c]) => (c.bucket ? [[k, c.bucket]] : [])));
  const ctx = ctxOf(env);
  for (const s of steps) {
    const kind = stepKind(s);
    if ("derive" in s) rows = deriveAll(rows, s.derive, env);
    else if ("filter" in s) rows = rows.filter((r) => testConditions(s.filter, (f) => r[f], ctx));
    else if ("sort" in s) {
      const keys = s.sort;
      rows = [...rows].sort((a, b) => {
        for (const [col, dir] of keys) {
          const d = compareValues(a[col], b[col]);
          if (d) return dir === "desc" ? -d : d;
        }
        return 0;
      });
    } else if ("top" in s) {
      const { n, rest } = s.top;
      if (rows.length > n) {
        const kept = rows.slice(0, n);
        if (rest) {
          const others = rows.slice(n);
          const row: Row = {};
          for (const k of Object.keys(rows[0] ?? {}))
            row[k] = additive.has(k)
              ? aggOf(
                  "sum",
                  others.map((r) => num(r[k])),
                )
              : null;
          row[rest.into] = localize(rest.label, env.locale, env.locale);
          kept.push(row);
        }
        rows = kept;
      }
    } else if ("forecast" in s) {
      const f = s.forecast;
      const period = periods[f.along] ?? "month";
      const bands = forecastBands(f);
      const blank = Object.fromEntries(
        bands.flatMap((b) => [
          [b.low, null],
          [b.high, null],
        ]),
      );
      const actual = rows.map((r) => ({ ...r, [f.flag]: 0, ...blank }));
      const dated = actual.filter((r) => typeof r[f.along] === "string").sort((a, b) => compareValues(a[f.along], b[f.along]));
      if (dated.length) {
        const fits = forecastAlong(dated, f, period, additive);
        const last = String(dated[dated.length - 1][f.along]).slice(0, 10);
        for (let k = 1; k <= f.periods; k++) {
          const row: Row = { [f.along]: addPeriods(last, period, k), [f.flag]: 1 };
          for (const c of f.cols) {
            const pt = fits[c]?.points[k - 1];
            row[c] = pt?.value ?? null;
            const b = bands.find((x) => x.col === c);
            if (b) {
              row[b.low] = pt?.low ?? null;
              row[b.high] = pt?.high ?? null;
            }
          }
          actual.push(row);
        }
      }
      rows = actual;
    } else if (kind === "group" && "group" in s) {
      const g = s.group;
      const read = (r: Row, col: string) => (g.bucket?.[col] ? bucketDate(r[col], g.bucket[col]) : (r[col] ?? null));
      const groups = new Map<string, Row[]>();
      for (const r of rows) {
        const k = JSON.stringify(g.by.map((b) => read(r, b)));
        const list = groups.get(k);
        if (list) list.push(r);
        else groups.set(k, [r]);
      }
      if (!g.by.length && !groups.size) groups.set("[]", []);
      rows = [...groups.values()].map((list) => {
        const row: Row = {};
        for (const b of g.by) row[b] = list[0] ? read(list[0], b) : null;
        for (const raw of g.measures) {
          const { agg, field, as, where, p } = measureOf(raw);
          const kept = where ? list.filter((r) => testConditions(where, (f) => r[f], ctx)) : list;
          row[as] = aggregate(agg, field, kept, p);
        }
        return row;
      });
      additive = new Set(g.measures.flatMap((raw) => (ADDITIVE.has(measureOf(raw).agg) ? [raw.as] : [])));
      periods = Object.fromEntries(g.by.flatMap((b) => (g.bucket?.[b] ? [[b, g.bucket[b]]] : periods[b] ? [[b, periods[b]]] : [])));
    }
  }
  return rows;
}

/** Computed columns, then steps. */
export function runPipeline(rows: Row[], p: Pipeline, env: PipelineEnv): Row[] {
  return runSteps(deriveAll(rows, p.derive, env), p.steps, env);
}

// ---------------------------------------------------------------------------
// Describing (Invariant 4: the card text comes from code)

export type DescribeTools = {
  label: (col: string) => string;
  param: (name: string) => string;
  value: (v: IRScalar) => string;
  text: (t: Record<string, string>) => string;
};

const OP_WORDS: Record<string, string> = {
  "=": "is",
  "!=": "is not",
  "<": "is below",
  "<=": "is at most",
  ">": "is above",
  ">=": "is at least",
  in: "is one of",
  notIn: "is not one of",
  contains: "contains",
  notContains: "does not contain",
};

/** "amount is above 5,000 and (status is overdue or days late is above 30)". */
export function describeConds(conds: readonly IRCondition[], t: DescribeTools): string {
  const one = (c: IRCondition, nested: boolean): string => {
    if (isLeaf(c)) {
      const [col, op] = c;
      if (op === "isNull") return `${t.label(col)} is empty`;
      if (op === "notNull") return `${t.label(col)} is set`;
      const raw = c[2] as IRValue;
      const vals = (Array.isArray(raw) ? raw : [raw]).map((v) => ((op === "contains" || op === "notContains") && typeof v === "string" ? `“${v}”` : t.value(v)));
      return `${t.label(col)} ${OP_WORDS[op] ?? op} ${vals.join(", ")}`;
    }
    const parts = ("any" in c ? c.any : c.all).map((x) => one(x, true));
    const s = parts.join("any" in c ? " or " : " and ");
    return nested && parts.length > 1 ? `(${s})` : s;
  };
  return conds.map((c) => one(c, conds.length > 1)).join(" and ");
}

const AGG_WORDS: Record<string, string> = { sum: "total", avg: "average", min: "lowest", max: "highest", count: "count" };

function describeWindow(as: string, w: WindowDef, t: DescribeTools): string {
  const of = t.label(w.of);
  const per = w.partition?.length ? `, for each ${w.partition.map((k) => (typeof k === "string" ? t.label(k) : `${k.bucket} of ${t.label(k.col)}`)).join(" and ")}` : "";
  const by = w.order ? ` by ${t.label(w.order)}${w.desc ? ", newest first" : ""}` : "";
  const name = t.label(as);
  switch (w.fn) {
    case "prev":
      return `${name} = ${of} ${w.n && w.n > 1 ? `${w.n} rows` : "one row"} earlier${by}${per}`;
    case "next":
      return `${name} = ${of} ${w.n && w.n > 1 ? `${w.n} rows` : "one row"} later${by}${per}`;
    case "shift": {
      const b = w.by!;
      const parts = [
        b.years ? `${Math.abs(b.years)} year${Math.abs(b.years) === 1 ? "" : "s"}` : "",
        b.months ? `${Math.abs(b.months)} month${Math.abs(b.months) === 1 ? "" : "s"}` : "",
        b.days ? `${Math.abs(b.days)} day${Math.abs(b.days) === 1 ? "" : "s"}` : "",
      ].filter(Boolean);
      const back = (b.years ?? 0) * 365 + (b.months ?? 0) * 30 + (b.days ?? 0) < 0;
      return `${name} = ${of} ${parts.join(" ")} ${back ? "earlier" : "later"} (by ${t.label(b.along)})${per}`;
    }
    case "running":
      return `${name} = running ${AGG_WORDS[w.agg ?? "sum"]} of ${of}${by}${per}`;
    case "moving":
      return `${name} = ${AGG_WORDS[w.agg ?? "avg"]} of ${of} over the last ${w.n} rows${by}${per}`;
    case "rank":
      return `${name} = rank by ${of}, ${w.desc === false ? "lowest" : "highest"} first${per}`;
    case "share":
      return `${name} = ${of} as % of the total${per}`;
    case "trend":
      return `${name} = straight-line trend of ${of}${by}${per}`;
  }
}

/** One line per computed column. */
export function describeDerive(items: readonly Derive[], t: DescribeTools): string[] {
  return items.map((d) => {
    if ("value" in d) return `Computed: ${t.label(d.as)} = ${describeExpr(d.value, t.label, t.param)}.`;
    if ("window" in d) return `Computed: ${describeWindow(d.as, d.window, t)}.`;
    const cases = d.cases.map((c) => `“${t.text(c.then)}” when ${describeConds(c.when, t)}`).join("; ");
    return `Labelled: ${t.label(d.as)} is ${cases}${d.else ? `; otherwise “${t.text(d.else)}”` : ""}.`;
  });
}

/** One line per step. */
export function describeSteps(steps: readonly Step[], t: DescribeTools): string[] {
  const out: string[] = [];
  for (const s of steps) {
    if ("derive" in s) out.push(...describeDerive(s.derive, t));
    else if ("filter" in s) out.push(`Then keeps rows where ${describeConds(s.filter, t)}.`);
    else if ("sort" in s) out.push(`Sorted by ${s.sort.map(([c, d]) => `${t.label(c)}${d === "desc" ? ", highest first" : ""}`).join(", then ")}.`);
    else if ("top" in s) out.push(`Shows the first ${s.top.n}${s.top.rest ? `; the rest are added up as “${t.text(s.top.rest.label)}”` : ""}.`);
    else if ("forecast" in s) {
      const f = s.forecast;
      const how: Record<ForecastMethod, string> = {
        auto: `with whichever of a straight line, a damped trend or a trend with a repeating ${f.season ? `${f.season}-period ` : ""}pattern best predicted the latest periods when they were held back`,
        linear: "extending the straight-line trend",
        trend: "following the recent trend, which fades out over time",
        seasonal: `following the recent trend and the pattern that repeats every ${f.season ? `${f.season} periods` : "year"}`,
      };
      const range = f.range === 0 ? "" : `, with the range it should fall in ${f.range ?? 80}% of the time`;
      out.push(
        `Adds ${f.periods} forecast period${f.periods === 1 ? "" : "s"} of ${f.cols.map(t.label).join(" and ")}, ${how[f.method ?? "auto"]}${range} (a projection, not data).`,
      );
    } else {
      const g = s.group;
      const ms = g.measures.map((raw) => {
        const { agg, field, as } = measureOf(raw);
        return `${t.label(as)} (${agg === "count" && field === "*" ? "count" : `${agg === "percentile" ? `${Math.round(((raw as { p: number }).p ?? 0.5) * 100)}th percentile` : (AGG_WORDS[agg] ?? agg)} of ${t.label(field)}`})`;
      });
      out.push(`Then grouped${g.by.length ? ` by ${g.by.map((b) => (g.bucket?.[b] ? `${g.bucket[b]} of ${t.label(b)}` : t.label(b))).join(" and ")}` : ""}: ${ms.join(", ")}.`);
    }
  }
  return out;
}
