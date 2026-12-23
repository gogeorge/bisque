import { BisqueError, MAX_ROWS } from "@bisquejs/core";
import type { ContractManifest, FieldType } from "@bisquejs/contract";
import { addDaysIso, BUCKETS, disclosureProblems, guardOf, isLeaf, measureOf, type IR, type IRCond, type IRCondition, type IRScalar, type IRValue, type Row } from "@bisquejs/ir";
import { binder } from "./binder";
import { dialectOf, type Dialect, type SqlDialect } from "./dialect";

/**
 * Where a resource's rows live. A string names a table or view (`"orders"`,
 * `"app.orders"`); `{ sql }` is a subquery the host writes, for derived
 * resources such as `sales`. The model never writes either: both come from
 * the host's own code.
 */
export type TableSource = string | { sql: string };

/**
 * The tenant filter for one resource, as `column → value` equalities that
 * every row of that resource must satisfy. `"database"` means the database
 * enforces tenancy on its own (row-level security, a schema or connection
 * per tenant), so no filter is added.
 */
export type Scope = ((resource: string) => Record<string, unknown>) | "database";

export type SqlCompileOptions = {
  manifest: ContractManifest;
  /** Resource → table, view or subquery. A resource without an entry reads the table of the same name. */
  tables?: Record<string, TableSource>;
  scope: Scope;
  params?: Record<string, unknown>;
  /** The database the statement is for. Postgres unless told otherwise. */
  dialect?: SqlDialect;
  /** ISO date used for `{today: n}`. Defaults to the current UTC date, as in the in-memory executor. */
  today?: string;
};

export type SqlColumn = { name: string; type: FieldType; agg?: string };

export type CompiledQuery = {
  /** One statement, with `$1…$n` placeholders for Postgres and `?` for MySQL and SQLite. Every value, tenant filters included, is in `values`. */
  text: string;
  values: unknown[];
  /** Output columns in order, with the types used to normalise what the driver returns. */
  columns: SqlColumn[];
  /** The row limit applied: the query's own, capped by the resource and by MAX_ROWS. */
  limit: number;
};

/** Name of the extra column that carries the row count before the limit. */
export const TOTAL_COLUMN = "bisque:total";

/** Quotes one identifier. Names come from the contract and the host, never from the request, but quoting keeps any name inert. */
export function quoteIdent(name: string, dialect?: SqlDialect): string {
  return dialectOf(dialect).quote(name);
}

function tableRef(source: TableSource, d: Dialect): string {
  if (typeof source === "string") return source.split(".").map(d.quote).join(".");
  return `(${source.sql})`;
}

/**
 * `FROM` text for one resource under the tenant filter, aliased. Shared by
 * the compiler and the distinct-values queries so both read the same rows.
 */
export function scopedFrom(
  resource: string,
  db: { tables?: Record<string, TableSource>; scope: Scope; dialect?: SqlDialect },
  bind: (v: unknown) => string,
  alias: string,
): string {
  const d = dialectOf(db.dialect);
  const source = tableRef(db.tables?.[resource] ?? resource, d);
  if (db.scope === "database") return `${source} AS ${d.quote(alias)}`;
  const cols = Object.entries(db.scope(resource) ?? {});
  // Fail closed: an empty filter would read every tenant's rows.
  if (!cols.length) throw new BisqueError(`scope returned no tenant filter for ${resource}; return one, or pass scope: "database" when the database enforces tenancy`);
  const where = cols.map(([c, v]) => d.scoped(d.quote(c), bind, v)).join(" AND ");
  return `(SELECT * FROM ${source} AS ${d.quote("t")} WHERE ${where}) AS ${d.quote(alias)}`;
}

const qualify = (scan: string, f: string) => (f.includes(".") ? f : `${scan}.${f}`);

function split(name: string): [string, string] {
  const dot = name.indexOf(".");
  return [name.slice(0, dot), name.slice(dot + 1)];
}

type Lookup = (name: string) => { expr: string; type: FieldType };

/**
 * Compiles a validated IR to one parameterised statement. Callers
 * validate first (`validateIR`) and resolve `match` filters (`runSql` does
 * both). Like `runIR`, this re-checks what would make it unsafe, joins along
 * undeclared refs, fields outside the contract and single values of
 * aggregate-only fields, so a bug elsewhere cannot widen what it reads.
 *
 * Semantics follow `runIR`: joins are many-to-one left joins, `!=` and
 * `notIn` keep nulls, `sum` of nothing is 0, and asc puts nulls last.
 */
export function compileSql(ir: IR, opts: SqlCompileOptions): CompiledQuery {
  const m = opts.manifest;
  const d = dialectOf(opts.dialect);
  const q = d.quote;
  const { bind, finish } = binder(d);
  const hidden = disclosureProblems(ir, m);
  if (hidden.length) throw new BisqueError("query rejected", hidden);

  const scanRes = m.resources[ir.scan];
  if (!scanRes) throw new BisqueError(`unknown resource ${ir.scan}`);
  const inScope = new Set([ir.scan]);

  const from = (resource: string) => scopedFrom(resource, opts, bind, resource);

  const fieldType = (name: string): { expr: string; type: FieldType } => {
    const [res, field] = split(qualify(ir.scan, name));
    if (!inScope.has(res)) throw new BisqueError(`${res} is not in the query`);
    const desc = m.resources[res]?.fields[field];
    if (!desc) throw new BisqueError(`unknown field ${res}.${field}`);
    return { expr: `${q(res)}.${q(field)}`, type: desc.type };
  };

  let sql = `FROM ${from(ir.scan)}`;
  for (const j of ir.join ?? []) {
    const [res, field] = split(qualify(ir.scan, j.on));
    if (!inScope.has(res) || m.resources[res]?.fields[field]?.ref !== j.to || inScope.has(j.to)) throw new BisqueError("undeclared join", []);
    const key = m.resources[j.to].key ?? "id";
    sql += ` LEFT JOIN ${from(j.to)} ON ${d.joined(`${q(j.to)}.${q(key)}`, `${q(res)}.${q(field)}`)}`;
    inScope.add(j.to);
  }

  const SKIP = Symbol("skip");
  const empty = (v: unknown) => v === undefined || v === null || v === "";
  const scalar = (v: IRScalar): unknown => {
    let out: unknown = v;
    if (v && typeof v === "object" && "param" in v) {
      const has = !!opts.params && v.param in opts.params;
      if (!has && !v.optional) throw new BisqueError(`param "${v.param}" has no value`);
      out = has ? opts.params![v.param] : undefined;
      if (v.part) out = out && typeof out === "object" && !Array.isArray(out) ? (out as Record<string, unknown>)[v.part] : undefined;
      if (v.optional && empty(out)) return SKIP;
      if (out === undefined) out = null;
    } else if (v && typeof v === "object" && "today" in v) {
      out = addDaysIso(opts.today ?? new Date().toISOString().slice(0, 10), v.today);
    }
    if (out !== null && typeof out === "object") throw new BisqueError("a query value must be text, a number, a boolean or null");
    return out;
  };

  /** One comparison as SQL, or null when it reads an empty optional param (dropped, as runIR drops it). */
  const leafSql = (c: IRCond, field: Lookup): string | null => {
    const { expr, type } = field(c[0]);
    const op = c[1];
    if (op === "isNull") return `${expr} IS NULL`;
    if (op === "notNull") return `${expr} IS NOT NULL`;
    if (op === "match") throw new BisqueError("resolve match filters before compiling (runSql does)");
    const raw = c[2] as IRValue;
    if (op === "in" || op === "notIn") {
      const list = (Array.isArray(raw) ? raw : [raw]).map(scalar).filter((x) => x !== SKIP);
      const present = list.filter((x) => x !== null);
      const parts = [
        present.length ? `${d.exact(expr, type)} IN (${present.map((x) => bind(d.value(x, type))).join(", ")})` : "FALSE",
        ...(list.length > present.length ? [`${expr} IS NULL`] : []),
      ];
      // COALESCE turns the unknown of a null field into false, so notIn keeps nulls as runIR does.
      const isIn = `COALESCE(${parts.join(" OR ")}, FALSE)`;
      return op === "in" ? isIn : `NOT ${isIn}`;
    }
    if (Array.isArray(raw)) throw new BisqueError(`${op} takes one value; use in for a list`);
    const v = scalar(raw);
    if (v === SKIP) return null;
    if (op === "contains" || op === "notContains") {
      const has = v === null ? "FALSE" : d.contains(expr, bind(String(v)));
      return op === "contains" ? has : `NOT ${has}`;
    }
    const sent = d.value(v, type);
    if (op === "=") return d.equal(expr, type, bind(sent), sent);
    if (op === "!=") return d.differs(expr, type, bind(sent));
    if (op === "<" || op === "<=" || op === ">" || op === ">=") return `${d.exact(expr, type)} ${op} ${bind(sent)}`;
    throw new BisqueError(`unknown operator ${op}`);
  };
  /** A condition tree as SQL; groups whose every comparison is dropped are dropped too. */
  const treeSql = (c: IRCondition, field: Lookup): string | null => {
    if (isLeaf(c)) return leafSql(c, field);
    const parts = ("any" in c ? c.any : c.all).map((x) => treeSql(x, field)).filter((x): x is string => x !== null);
    if (!parts.length) return null;
    return `(${parts.join("any" in c ? " OR " : " AND ")})`;
  };
  const listSql = (conds: readonly IRCondition[] | undefined, field: Lookup): string | null => {
    const parts = (conds ?? []).map((c) => treeSql(c, field)).filter((x): x is string => x !== null);
    return parts.length ? parts.join(" AND ") : null;
  };
  const whereSql = listSql(ir.where, fieldType);
  if (whereSql) sql += ` WHERE ${whereSql}`;

  // Dates leave the database as YYYY-MM-DD text, the form the in-memory executor holds them in.
  const out = d.output;
  // A bucketed field is the first day of its period, grouped and returned as a date (weeks start on Monday in both).
  const read = (name: string, field: Lookup): { expr: string; type: FieldType } => {
    const f = field(name);
    const period = ir.bucket?.[name];
    if (!period) return { expr: d.exact(f.expr, f.type), type: f.type };
    if (!(BUCKETS as readonly string[]).includes(period)) throw new BisqueError(`unknown bucket ${period}`);
    if (f.type !== "date" && f.type !== "datetime") throw new BisqueError(`${name} is not a date`);
    return { expr: d.bucket(f.expr, period), type: "date" };
  };
  const columns: SqlColumn[] = [];
  const projections: string[] = [];
  const grouping = !!(ir.groupBy?.length || ir.measures?.length);
  if (grouping) {
    // Without percentile_cont, rows are ranked in an inner query and the grouping reads from it.
    const ranked = !d.percentile && (ir.measures ?? []).some((x) => measureOf(x).agg === "percentile");
    const carried = new Map<string, string>();
    const inner: string[] = [];
    const field: Lookup = ranked
      ? (name) => {
          const f = fieldType(name);
          const full = qualify(ir.scan, name);
          if (!carried.has(full)) carried.set(full, `${f.expr} AS ${q(full)}`);
          return { expr: `${q("b")}.${q(full)}`, type: f.type };
        }
      : fieldType;
    const groupExprs: string[] = [];
    for (const g of ir.groupBy ?? []) {
      const f = read(g, field);
      // MySQL's only_full_group_by accepts an output expression only when the same text is grouped by.
      groupExprs.push(d.name === "mysql" ? out(f.expr, f.type) : f.expr);
      projections.push(`${out(f.expr, f.type)} AS ${q(g)}`);
      columns.push({ name: g, type: f.type });
    }
    for (const [i, raw] of (ir.measures ?? []).entries()) {
      const { agg, field: of, as, where, p } = measureOf(raw);
      // The same rows runIR keeps for the measure: aggregate FILTER, or a CASE where the database has none.
      const ws = listSql(where, field);
      const over = (fn: string, x: string, distinct = "") =>
        !ws ? `${fn}(${distinct}${x})` : d.filter ? `${fn}(${distinct}${x}) FILTER (WHERE ${ws})` : `${fn}(${distinct}CASE WHEN ${ws} THEN ${x === "*" ? "1" : x} END)`;
      if (agg === "count" && of === "*") {
        projections.push(`${over("count", "*")} AS ${q(as)}`);
        columns.push({ name: as, type: "number", agg });
        continue;
      }
      const f = field(of);
      const exact = d.exact(f.expr, f.type);
      const percentile = (): string => {
        const at = Number(p ?? 0.5);
        if (d.percentile) return `${d.percentile(f.expr, bind(at))}${ws ? ` FILTER (WHERE ${ws})` : ""}`;
        if (!(at >= 0 && at <= 1)) throw new BisqueError("a percentile is between 0 and 1");
        const raws = listSql(where, fieldType);
        const x = raws ? `CASE WHEN ${raws} THEN ${fieldType(of).expr} END` : fieldType(of).expr;
        const part = ir.groupBy?.length ? `PARTITION BY ${ir.groupBy.map((g) => read(g, fieldType).expr).join(", ")} ` : "";
        const [xn, rn, cn] = [`x${i}`, `r${i}`, `c${i}`];
        inner.push(`${x} AS ${q(xn)}`, `ROW_NUMBER() OVER (${part}ORDER BY ${x} IS NULL, ${x}) AS ${q(rn)}`, `COUNT(${x}) OVER (${part.trim()}) AS ${q(cn)}`);
        const b = (n: string) => `${q("b")}.${q(n)}`;
        // As percentile_cont: position p·(n−1) in the sorted values, interpolated between its neighbours.
        const pos = `(${at} * (${b(cn)} - 1))`;
        const lo = d.name === "sqlite" ? `CAST(${pos} AS INTEGER)` : `FLOOR(${pos})`;
        return `SUM(CASE ${b(rn)} WHEN ${lo} + 1 THEN ${b(xn)} * (1 - (${pos} - ${lo})) WHEN ${lo} + 2 THEN ${b(xn)} * (${pos} - ${lo}) END)`;
      };
      const expr =
        agg === "sum"
          ? `COALESCE(${over("sum", f.expr)}, 0)`
          : agg === "avg"
            ? over("avg", f.expr)
            : agg === "count"
              ? over("count", f.expr)
              : agg === "countDistinct"
                ? over("count", exact, "DISTINCT ")
                : agg === "min"
                  ? out(over("min", exact), f.type)
                  : agg === "max"
                    ? out(over("max", exact), f.type)
                    : agg === "percentile"
                      ? percentile()
                      : agg === "stddev"
                        ? d.stddev((x, fn) => over(fn, x(f.expr)))
                        : null;
      if (!expr) throw new BisqueError(`unknown aggregate ${agg}`);
      const guard = guardOf(m, ir.scan, of);
      let shown = expr;
      if (guard) {
        // Too few records behind it: null, exactly as when there are none.
        let n = over("count", f.expr);
        if (guard.per) {
          const per = field(guard.per);
          n = over("count", `CASE WHEN ${f.expr} IS NOT NULL THEN ${d.exact(per.expr, per.type)} END`, "DISTINCT ");
        }
        shown = `CASE WHEN ${n} >= ${Math.floor(guard.min)} THEN ${expr} END`;
      }
      projections.push(`${shown} AS ${q(as)}`);
      columns.push({ name: as, type: agg === "min" || agg === "max" ? f.type : "number", agg });
    }
    if (ranked) sql = `FROM (SELECT ${[...carried.values(), ...inner].join(", ")} ${sql}) AS ${q("b")}`;
    if (groupExprs.length) sql += ` GROUP BY ${groupExprs.join(", ")}`;
  } else {
    for (const s of ir.select ?? []) {
      const f = read(s, fieldType);
      projections.push(`${out(f.expr, f.type)} AS ${q(s)}`);
      columns.push({ name: s, type: f.type });
    }
  }
  if (!projections.length) throw new BisqueError("a query must select fields, or group and measure");

  const known = new Set(columns.map((c) => c.name));
  const order = (ir.orderBy ?? []).map(([col, dir]) => {
    if (!known.has(col)) throw new BisqueError(`order by an output column, not ${col}`);
    // Nulls last ascending and first descending, as runIR does.
    if (d.nullsOrder) return `${q(col)} ${dir === "desc" ? "DESC NULLS FIRST" : "ASC NULLS LAST"}`;
    const way = dir === "desc" ? "DESC" : "ASC";
    return `${q("q")}.${q(col)} IS NULL ${way}, ${q("q")}.${q(col)} ${way}`;
  });

  const limit = Math.min(ir.limit, scanRes.cap ?? MAX_ROWS, MAX_ROWS);
  if (!Number.isInteger(limit) || limit < 1) throw new BisqueError("limit must be a positive integer");
  const limitSql = d.inlineLimit ? String(limit) : bind(limit);
  let text: string;
  // MySQL would read a name inside ORDER BY's expression as a table's column, so there the ordering also runs over the finished rows.
  if (ir.having?.length || (order.length && !d.nullsOrder)) {
    if (ir.having?.length && !grouping) throw new BisqueError("having filters grouped results");
    // Having compares output columns by name, so the grouped query becomes a subquery and the filter, count and limit run over its rows.
    const outer: Lookup = (name) => {
      const c = columns.find((x) => x.name === name);
      if (!c) throw new BisqueError(`having names an output column, not ${name}`);
      // Dates are text by now.
      return { expr: `${q("q")}.${q(name)}`, type: d.name !== "postgres" && (c.type === "date" || c.type === "datetime") ? "string" : c.type };
    };
    const hs = listSql(ir.having, outer);
    text = `SELECT ${q("q")}.*, count(*) OVER () AS ${q(TOTAL_COLUMN)} FROM (SELECT ${projections.join(", ")} ${sql}) AS ${q("q")}${hs ? ` WHERE ${hs}` : ""}${order.length ? ` ORDER BY ${order.join(", ")}` : ""} LIMIT ${limitSql}`;
  } else {
    // The window runs after GROUP BY and before LIMIT, so it counts output rows as runIR's `total` does.
    text = `SELECT ${projections.join(", ")}, count(*) OVER () AS ${q(TOTAL_COLUMN)} ${sql}${order.length ? ` ORDER BY ${order.join(", ")}` : ""} LIMIT ${limitSql}`;
  }
  return { ...finish(text), columns, limit };
}

const clean = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * Turns what a database driver returns into what `runIR` returns: numbers
 * (drivers hand back `numeric` and `bigint` as text), booleans (MySQL and
 * SQLite hand back 0 and 1), ISO dates, and the
 * same rounding for sums and averages.
 */
export function normalizeRow(row: Row, columns: SqlColumn[]): Row {
  const out: Row = {};
  for (const c of columns) {
    let v = row[c.name];
    if (v === undefined) v = null;
    if (v !== null && c.type === "number") {
      const n = typeof v === "number" ? v : Number(v);
      v = c.agg === "sum" || c.agg === "avg" || c.agg === "percentile" || c.agg === "stddev" ? clean(n) : n;
    } else if (v !== null && c.type === "boolean" && typeof v !== "boolean") {
      v = Number(v) !== 0;
    } else if (c.type === "datetime" && typeof v === "string") {
      // MySQL writes six decimals of a second; ISO text here has three.
      v = v.replace(/(\.\d{3})\d{3}Z$/, "$1Z");
    } else if (v instanceof Date) {
      v = c.type === "date" ? v.toISOString().slice(0, 10) : v.toISOString();
    }
    out[c.name] = v;
  }
  return out;
}
