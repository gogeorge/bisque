import { BisqueError, MAX_ROWS, canonicalJson } from "@bisquejs/core";
import type { ContractManifest } from "@bisquejs/contract";
import { bucketDate, measureOf, type IR, type IRCond, type IRScalar, type IRValue, type Row } from "./schema";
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

function resolveScalar(v: IRScalar, opts: RunOptions): unknown {
  if (v && typeof v === "object" && "param" in v) {
    if (!opts.params || !(v.param in opts.params)) throw new BisqueError(`param "${v.param}" has no value`);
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
  if (!vals.length) return agg === "sum" ? 0 : null;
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
 * joins), so a bug elsewhere cannot widen what it reads.
 */
export function runIR(input: IR, src: Source, opts: RunOptions): QueryResult {
  const m = opts.manifest;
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
  const filter = (rs: Row[], conds: IRCond[]) => {
    for (const c of conds) {
      const f = qualify(ir.scan, c[0]);
      const v = c.length === 3 ? resolveValue(c[2] as IRValue, opts) : undefined;
      rs = rs.filter((r) => cmp(r[f], c[1], v));
    }
    return rs;
  };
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
        const { agg, field, as, where } = measureOf(raw);
        row[as] = aggregate(agg, field === "*" ? "*" : qualify(ir.scan, field), where ? filter(g, where) : g);
      }
      return row;
    });
  } else {
    const select = ir.select ?? [];
    out = rows.map((r) => Object.fromEntries(select.map((f) => [f, read(r, f)])));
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
