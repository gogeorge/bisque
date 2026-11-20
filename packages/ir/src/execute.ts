import { BisqueError, MAX_ROWS, canonicalJson, own } from "@bisque/core";
import type { ContractManifest } from "@bisque/contract";
import { expandMetrics } from "./metrics";
import { bucketDate, measureOf, type IR, type IRCond, type IRScalar, type IRValue, type Row } from "./schema";
import { resolveMatches, type MatchResolution } from "./match";
import { applyCompute } from "./compute";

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

/**
 * A row's fields under `resource.field`. Fields the contract types as numbers
 * are read as numbers when they arrive as numeric strings (numeric columns
 * over JSON), so comparisons, sorting and aggregates treat them as numbers.
 */
function prefix(resource: string, row: Row, numbers: ReadonlySet<string>): Row {
  const out: Row = {};
  for (const k in row) {
    const v = row[k];
    out[`${resource}.${k}`] = numbers.has(k) && typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : v;
  }
  return out;
}

function numberFields(m: ContractManifest, resource: string): Set<string> {
  const fields = own(m.resources, resource)?.fields ?? {};
  return new Set(Object.keys(fields).filter((f) => fields[f].type === "number"));
}

export function addDaysIso(date: string, days: number): string {
  const d = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function resolveScalar(v: IRScalar, opts: RunOptions): unknown {
  if (v && typeof v === "object" && "param" in v) {
    if (!opts.params || !Object.hasOwn(opts.params, v.param)) throw new BisqueError(`param "${v.param}" has no value`);
    return opts.params[v.param];
  }
  if (v && typeof v === "object" && "today" in v) return addDaysIso(opts.today ?? new Date().toISOString().slice(0, 10), v.today);
  return v;
}

function resolveValue(v: IRValue, opts: RunOptions): unknown {
  return Array.isArray(v) ? v.map((x) => resolveScalar(x, opts)) : resolveScalar(v, opts);
}

function cmp(a: unknown, op: string, b: unknown): boolean {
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
    case "isNull":
      return a == null;
    case "notNull":
      return a != null;
  }
  throw new BisqueError(`unknown operator ${op}`);
}

const clean = (n: number) => Math.round(n * 1e6) / 1e6;

function aggregate(agg: string, field: string, rows: Row[]): unknown {
  if (agg === "count") return field === "*" ? rows.length : rows.filter((r) => r[field] != null).length;
  const vals = rows.map((r) => r[field]).filter((v) => v != null);
  if (agg === "countDistinct") return new Set(vals.map(String)).size;
  if (agg === "sum" || agg === "avg") {
    // Numbers often arrive as strings (numeric columns over JSON); `+` would join them, so they are converted, and anything that is no number is left out.
    const nums = vals.map(Number).filter(Number.isFinite);
    if (!nums.length) return agg === "sum" ? 0 : null;
    const total = nums.reduce((a, b) => a + b, 0);
    return clean(agg === "sum" ? total : total / nums.length);
  }
  if (!vals.length) return null;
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
 * joins), so a bug elsewhere cannot widen what it reads.
 */
export function runIR(input: IR, src: Source, opts: RunOptions): QueryResult {
  const m = opts.manifest;
  const expanded = expandMetrics(input, m);
  if (expanded.problems.length) throw new BisqueError("query rejected", expanded.problems);
  const { ir, resolution } = resolveMatches(expanded.ir, src, m);
  const scanRes = own(m.resources, ir.scan);
  if (!scanRes) throw new BisqueError(`unknown resource ${ir.scan}`);
  const scanNumbers = numberFields(m, ir.scan);
  let rows = src(ir.scan).map((r) => prefix(ir.scan, r, scanNumbers));
  const inScope = new Set([ir.scan]);
  for (const j of ir.join ?? []) {
    const on = qualify(ir.scan, j.on);
    const [res, field] = [on.slice(0, on.indexOf(".")), on.slice(on.indexOf(".") + 1)];
    if (!inScope.has(res) || own(own(m.resources, res)?.fields, field)?.ref !== j.to) throw new BisqueError("undeclared join", []);
    const key = own(m.resources, j.to)?.key ?? "id";
    const toNumbers = numberFields(m, j.to);
    const idx = new Map(src(j.to).map((t) => [String(t[key]), prefix(j.to, t, toNumbers)]));
    // Many-to-one: each row gains at most one partner, so cardinality never grows.
    rows = rows.map((r) => ({ ...r, ...(idx.get(String(r[on])) ?? {}) }));
    inScope.add(j.to);
  }
  for (const b of ir.bucket ?? []) {
    const from = qualify(ir.scan, b.field);
    const to = `${ir.scan}.${b.as}`;
    rows = rows.map((r) => ({ ...r, [to]: bucketDate(r[from], b.by) }));
  }
  const passes = (conds: IRCond[]) => {
    const tests = conds.map((c) => {
      const f = qualify(ir.scan, c[0]);
      const v = c.length === 3 ? resolveValue(c[2] as IRValue, opts) : undefined;
      return (r: Row) => cmp(r[f], c[1], v);
    });
    return (r: Row) => tests.every((t) => t(r));
  };
  if (ir.where?.length) rows = rows.filter(passes(ir.where));
  let out: Row[];
  if (ir.groupBy?.length || ir.measures?.length) {
    const groupBy = ir.groupBy ?? [];
    const groups = new Map<string, Row[]>();
    for (const r of rows) {
      const k = JSON.stringify(groupBy.map((g) => r[qualify(ir.scan, g)] ?? null));
      const g = groups.get(k);
      if (g) g.push(r);
      else groups.set(k, [r]);
    }
    if (!groupBy.length && !groups.size) groups.set("[]", []);
    const measures = (ir.measures ?? []).map((raw) => {
      const x = measureOf(raw);
      if (x.agg === "metric") throw new BisqueError(`metric ${x.field} was not expanded`);
      return { agg: x.agg, field: x.field === "*" ? "*" : qualify(ir.scan, x.field), as: x.as, keep: x.where?.length ? passes(x.where) : null };
    });
    out = [...groups.values()].map((g) => {
      const row: Row = {};
      for (const f of groupBy) row[f] = g[0]?.[qualify(ir.scan, f)] ?? null;
      // A filtered measure ("returned pieces") counts only its own rows of the group; the group stays.
      for (const x of measures) row[x.as] = aggregate(x.agg, x.field, x.keep ? g.filter(x.keep) : g);
      return row;
    });
  } else {
    const select = ir.select ?? [];
    out = rows.map((r) => Object.fromEntries(select.map((f) => [f, r[qualify(ir.scan, f)] ?? null])));
  }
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
  return { rows: applyCompute(out.slice(0, n), ir.compute), total, truncated: total > n, resolution };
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
