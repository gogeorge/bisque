import { BisqueError, MAX_ROWS, canonicalJson } from "@bisquejs/core";
import type { ContractManifest } from "@bisquejs/contract";
import { disclosureProblems, guardOf } from "./disclose";
import { bucketDate, isLeaf, measureOf, type IR, type IRCondition, type IRScalar, type IRValue, type Row } from "./schema";
import { resolveMatches, type MatchResolution } from "./match";

export type Source = (resource: string) => Row[];

export type RunOptions = {
  manifest: ContractManifest;
  params?: Record<string, unknown>;
  /** ISO date used for `{today: n}`. Defaults to the current date. */
  today?: string;
};

export type QueryResult = {
  rows: Row[];
  /** Row count before the limit was applied. */
  total: number;
  truncated: boolean;
  /** How each `match` filter's names were resolved locally (issue I2). */
  resolution: MatchResolution[];
};

const qualify = (scan: string, f: string) => (f.includes(".") ? f : `${scan}.${f}`);

function prefix(resource: string, row: Row): Row {
  const out: Row = {};
  for (const k in row) out[`${resource}.${k}`] = row[k];
  return out;
}

export function addDaysIso(date: string, days: number): string {
  const d = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** What a condition value is resolved against: the params' values and today's date. */
export type ValueContext = { params?: Record<string, unknown>; today?: string };

/** Returned for an optional param that is empty: the condition is dropped. */
export const SKIP: unique symbol = Symbol("skip");

const isEmpty = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);

function resolveScalar(v: IRScalar, ctx: ValueContext): unknown {
  if (v && typeof v === "object" && "param" in v) {
    const has = !!ctx.params && v.param in ctx.params;
    if (!has && !v.optional) throw new BisqueError(`param "${v.param}" has no value`);
    let val = has ? ctx.params![v.param] : undefined;
    if (v.part) val = val && typeof val === "object" ? (val as Record<string, unknown>)[v.part] : undefined;
    if (v.optional && isEmpty(val)) return SKIP;
    return val ?? null;
  }
  if (v && typeof v === "object" && "today" in v) return addDaysIso(ctx.today ?? new Date().toISOString().slice(0, 10), v.today);
  return v;
}

/** A condition's value, or SKIP when it reads an empty optional param. */
export function resolveIRValue(v: IRValue, ctx: ValueContext): unknown {
  if (!Array.isArray(v)) return resolveScalar(v, ctx);
  return v.map((x) => resolveScalar(x, ctx)).filter((x) => x !== SKIP);
}

const lower = (v: unknown) => String(v).toLowerCase();

/** One comparison, with the executor's null rules: `!=`, `notIn` and `notContains` keep nulls; orderings never match null. */
export function compareOp(a: unknown, op: string, b: unknown): boolean {
  switch (op) {
    case "=":
      return a === b || (a != null && b != null && String(a) === String(b));
    case "!=":
      return !(a === b || (a != null && b != null && String(a) === String(b)));
    case "<":
      return a != null && b != null && (a as number) < (b as number);
    case "<=":
      return a != null && b != null && (a as number) <= (b as number);
    case ">":
      return a != null && b != null && (a as number) > (b as number);
    case ">=":
      return a != null && b != null && (a as number) >= (b as number);
    case "in":
      return (b as unknown[]).some((x) => x === a || String(x) === String(a));
    case "notIn":
      return !(b as unknown[]).some((x) => x === a || String(x) === String(a));
    case "contains":
      return a != null && b != null && lower(a).includes(lower(b));
    case "notContains":
      return !(a != null && b != null && lower(a).includes(lower(b)));
    case "isNull":
      return a == null;
    case "notNull":
      return a != null;
  }
  throw new BisqueError(`unknown operator ${op}`);
}

/**
 * A condition tree on one row: true, false, or null when every comparison in
 * it reads an empty optional param (then it is left out of its group).
 */
export function testCondition(c: IRCondition, get: (field: string) => unknown, ctx: ValueContext): boolean | null {
  if (isLeaf(c)) {
    const v = c.length === 3 ? resolveIRValue(c[2] as IRValue, ctx) : undefined;
    if (v === SKIP) return null;
    return compareOp(get(c[0]), c[1], v);
  }
  const results = ("any" in c ? c.any : c.all).map((x) => testCondition(x, get, ctx)).filter((x): x is boolean => x !== null);
  if (!results.length) return null;
  return "any" in c ? results.some(Boolean) : results.every(Boolean);
}

/** Every condition of a list holds (a dropped one counts as holding). */
export function testConditions(conds: readonly IRCondition[] | undefined, get: (field: string) => unknown, ctx: ValueContext): boolean {
  for (const c of conds ?? []) if (testCondition(c, get, ctx) === false) return false;
  return true;
}

const clean = (n: number) => Math.round(n * 1e6) / 1e6;

/** One aggregate over rows, as Postgres computes it (percentile is percentile_cont; stddev is stddev_samp). */
export function aggregate(agg: string, field: string, rows: Row[], p?: number): unknown {
  if (agg === "count") return field === "*" ? rows.length : rows.filter((r) => r[field] != null).length;
  const vals = rows.map((r) => r[field]).filter((v) => v != null);
  if (agg === "countDistinct") return new Set(vals.map(String)).size;
  if (!vals.length) return agg === "sum" ? 0 : null;
  if (agg === "percentile") {
    const sorted = (vals as number[]).slice().sort((a, b) => a - b);
    const pos = (p ?? 0.5) * (sorted.length - 1);
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    return clean(sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo));
  }
  if (agg === "stddev") {
    if (vals.length < 2) return null;
    const ns = vals as number[];
    const mean = ns.reduce((a, b) => a + b, 0) / ns.length;
    return clean(Math.sqrt(ns.reduce((a, b) => a + (b - mean) ** 2, 0) / (ns.length - 1)));
  }
  if (agg === "sum") return clean((vals as number[]).reduce((a, b) => a + b, 0));
  if (agg === "avg") return clean((vals as number[]).reduce((a, b) => a + b, 0) / vals.length);
  // biome-ignore lint/complexity/useMathMinMax: also compares dates and strings, which Math.min would turn into NaN.
  if (agg === "min") return vals.reduce((a, b) => ((b as number) < (a as number) ? b : a));
  // biome-ignore lint/complexity/useMathMinMax: as for min.
  if (agg === "max") return vals.reduce((a, b) => ((b as number) > (a as number) ? b : a));
  throw new BisqueError(`unknown aggregate ${agg}`);
}

function compareValues(a: unknown, b: unknown): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
}

/**
 * Runs a validated IR over in-memory rows (Listing 4). Callers validate
 * first; this function re-checks only what would make it unsafe (undeclared
 * joins, aggregate-only fields), so a bug elsewhere cannot widen what it reads.
 */
export function runIR(input: IR, src: Source, opts: RunOptions): QueryResult {
  const m = opts.manifest;
  const hidden = disclosureProblems(input, m);
  if (hidden.length) throw new BisqueError("query rejected", hidden);
  const { ir, resolution } = resolveMatches(input, src, m);
  const scanRes = m.resources[ir.scan];
  if (!scanRes) throw new BisqueError(`unknown resource ${ir.scan}`);
  let rows = src(ir.scan).map((r) => prefix(ir.scan, r));
  const inScope = new Set([ir.scan]);
  for (const j of ir.join ?? []) {
    const on = qualify(ir.scan, j.on);
    const [res, field] = [on.slice(0, on.indexOf(".")), on.slice(on.indexOf(".") + 1)];
    if (!inScope.has(res) || m.resources[res]?.fields[field]?.ref !== j.to) throw new BisqueError("undeclared join", []);
    const key = m.resources[j.to].key ?? "id";
    const idx = new Map(src(j.to).map((t) => [String(t[key]), prefix(j.to, t)]));
    // Many-to-one: each row gains at most one partner, so cardinality never grows.
    rows = rows.map((r) => ({ ...r, ...(idx.get(String(r[on])) ?? {}) }));
    inScope.add(j.to);
  }
  const filter = (rs: Row[], conds: readonly IRCondition[]) => (conds.length ? rs.filter((r) => testConditions(conds, (f) => r[qualify(ir.scan, f)], opts)) : rs);
  rows = filter(rows, ir.where ?? []);
  // A bucketed field reads as the first day of its period; filters above saw the raw date.
  const read = (r: Row, f: string) => {
    const v = r[qualify(ir.scan, f)] ?? null;
    const period = ir.bucket?.[f];
    return period ? bucketDate(v, period) : v;
  };
  let out: Row[];
  if (ir.groupBy?.length || ir.measures?.length) {
    const groupBy = ir.groupBy ?? [];
    const groups = new Map<string, Row[]>();
    for (const r of rows) {
      const k = JSON.stringify(groupBy.map((g) => read(r, g)));
      const g = groups.get(k);
      if (g) g.push(r);
      else groups.set(k, [r]);
    }
    if (!groupBy.length && !groups.size) groups.set("[]", []);
    out = [...groups.values()].map((g) => {
      const row: Row = {};
      for (const f of groupBy) row[f] = g[0] ? read(g[0], f) : null;
      for (const raw of ir.measures ?? []) {
        const { agg, field, as, where, p } = measureOf(raw);
        const kept = where ? filter(g, where) : g;
        const col = field === "*" ? "*" : qualify(ir.scan, field);
        const guard = field === "*" ? null : guardOf(m, ir.scan, field);
        if (guard) {
          // Too few records behind it: empty, exactly as when there are none.
          const behind = kept.filter((r) => r[col] != null);
          const n = guard.per
            ? new Set(
                behind
                  .map((r) => r[guard.per!])
                  .filter((v) => v != null)
                  .map(String),
              ).size
            : behind.length;
          if (n < guard.min) {
            row[as] = null;
            continue;
          }
        }
        row[as] = aggregate(agg, col, kept, p);
      }
      return row;
    });
  } else {
    const select = ir.select ?? [];
    out = rows.map((r) => Object.fromEntries(select.map((f) => [f, read(r, f)])));
  }
  if (ir.having?.length) out = out.filter((r) => testConditions(ir.having, (f) => r[f], opts));
  if (ir.orderBy?.length) {
    const keys = ir.orderBy;
    out.sort((a, b) => {
      for (const [col, dir] of keys) {
        const d = compareValues(a[col], b[col]);
        if (d) return dir === "desc" ? -d : d;
      }
      return 0;
    });
  }
  const total = out.length;
  const n = Math.min(ir.limit, scanRes.cap ?? MAX_ROWS, MAX_ROWS);
  return { rows: out.slice(0, n), total, truncated: total > n, resolution };
}

/** Anything that can run IR: the in-memory executor in v1; a server executor after it. */
export interface Executor {
  run(ir: IR, opts: RunOptions): Promise<QueryResult>;
  /** Distinct values of a field, for host-shared lookup values. Only called for `share` fields. */
  distinct(resource: string, field: string): Promise<string[]>;
  /** Changes whenever the underlying data changes (issue I9). */
  version(): unknown;
  subscribe?(listener: () => void): () => void;
}

export type DerivedBindings<S> = Record<string, (store: S) => Row[]>;

/**
 * Executor over a client-held store, for hosts that already keep the
 * tenant's working set in the browser (4caster). Results are memoized on
 * (query, params, store identity), so a Realtime update that replaces the
 * store invalidates everything at once.
 */
export function memoryExecutor<S extends object>(getStore: () => S, derived: DerivedBindings<S> = {}, opts: { subscribe?: (listener: () => void) => () => void } = {}): Executor {
  const derivedCache = new WeakMap<S, Map<string, Row[]>>();
  const resultCache = new WeakMap<S, Map<string, QueryResult>>();
  const source =
    (store: S): Source =>
    (resource) => {
      if (derived[resource]) {
        let m = derivedCache.get(store);
        if (!m) derivedCache.set(store, (m = new Map()));
        let rows = m.get(resource);
        if (!rows) m.set(resource, (rows = derived[resource](store)));
        return rows;
      }
      const rows = (store as Record<string, unknown>)[resource];
      if (!Array.isArray(rows)) throw new BisqueError(`the store has no rows for resource "${resource}"; bind it or declare it derived`);
      return rows as Row[];
    };
  return {
    async run(ir, ro) {
      const store = getStore();
      // Pin the date now, so `{today: n}` results do not outlive the day they were computed on.
      const today = ro.today ?? new Date().toISOString().slice(0, 10);
      // The full canonical text, not a hash of it: a collision would return another query's rows.
      const key = canonicalJson({ ir, params: ro.params ?? {}, today });
      let cache = resultCache.get(store);
      if (!cache) resultCache.set(store, (cache = new Map()));
      const hit = cache.get(key);
      if (hit) return hit;
      const res = runIR(ir, source(store), { ...ro, today });
      cache.set(key, res);
      return res;
    },
    async distinct(resource, field) {
      const rows = source(getStore())(resource);
      return [
        ...new Set(
          rows
            .map((r) => r[field])
            .filter((v) => v != null)
            .map(String),
        ),
      ].sort((a, b) => a.localeCompare(b));
    },
    version: () => getStore(),
    subscribe: opts.subscribe,
  };
}
