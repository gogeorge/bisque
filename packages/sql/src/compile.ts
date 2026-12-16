import { BisqueError, MAX_ROWS } from "@bisquejs/core";
import type { ContractManifest, FieldType } from "@bisquejs/contract";
import { addDaysIso, BUCKETS, measureOf, type IR, type IRCond, type IRScalar, type IRValue, type Row } from "@bisquejs/ir";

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
  /** ISO date used for `{today: n}`. Defaults to the current UTC date, as in the in-memory executor. */
  today?: string;
};

export type SqlColumn = { name: string; type: FieldType; agg?: string };

export type CompiledQuery = {
  /** One Postgres statement with `$1…$n` placeholders. Every value, tenant filters included, is in `values`. */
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
export function quoteIdent(name: string): string {
  if (!name || name.includes("\0")) throw new BisqueError(`bad SQL identifier ${JSON.stringify(name)}`);
  return `"${name.replace(/"/g, '""')}"`;
}

function tableRef(source: TableSource): string {
  if (typeof source === "string") return source.split(".").map(quoteIdent).join(".");
  return `(${source.sql})`;
}

/**
 * `FROM` text for one resource under the tenant filter, aliased. Shared by
 * the compiler and the distinct-values queries so both read the same rows.
 */
export function scopedFrom(resource: string, db: { tables?: Record<string, TableSource>; scope: Scope }, bind: (v: unknown) => string, alias: string): string {
  const source = tableRef(db.tables?.[resource] ?? resource);
  if (db.scope === "database") return `${source} AS ${quoteIdent(alias)}`;
  const cols = Object.entries(db.scope(resource) ?? {});
  // Fail closed: an empty filter would read every tenant's rows.
  if (!cols.length) throw new BisqueError(`scope returned no tenant filter for ${resource}; return one, or pass scope: "database" when the database enforces tenancy`);
  const where = cols.map(([c, v]) => `${quoteIdent(c)} = ${bind(v)}`).join(" AND ");
  return `(SELECT * FROM ${source} AS "t" WHERE ${where}) AS ${quoteIdent(alias)}`;
}

const qualify = (scan: string, f: string) => (f.includes(".") ? f : `${scan}.${f}`);

function split(name: string): [string, string] {
  const dot = name.indexOf(".");
  return [name.slice(0, dot), name.slice(dot + 1)];
}

/**
 * Compiles a validated IR to one parameterised statement (Postgres). Callers
 * validate first (`validateIR`) and resolve `match` filters (`runSql` does
 * both). Like `runIR`, this re-checks what would make it unsafe, joins along
 * undeclared refs and fields outside the contract, so a bug elsewhere cannot
 * widen what it reads.
 *
 * Semantics follow `runIR`: joins are many-to-one left joins, `!=` and
 * `notIn` keep nulls, `sum` of nothing is 0, and asc puts nulls last.
 */
export function compileSql(ir: IR, opts: SqlCompileOptions): CompiledQuery {
  const m = opts.manifest;
  const values: unknown[] = [];
  const bind = (v: unknown) => {
    values.push(v);
    return `$${values.length}`;
  };

  const scanRes = m.resources[ir.scan];
  if (!scanRes) throw new BisqueError(`unknown resource ${ir.scan}`);
  const inScope = new Set([ir.scan]);

  const from = (resource: string) => scopedFrom(resource, opts, bind, resource);

  const fieldType = (name: string): { expr: string; type: FieldType } => {
    const [res, field] = split(qualify(ir.scan, name));
    if (!inScope.has(res)) throw new BisqueError(`${res} is not in the query`);
    const desc = m.resources[res]?.fields[field];
    if (!desc) throw new BisqueError(`unknown field ${res}.${field}`);
    return { expr: `${quoteIdent(res)}.${quoteIdent(field)}`, type: desc.type };
  };

  let sql = `FROM ${from(ir.scan)}`;
  for (const j of ir.join ?? []) {
    const [res, field] = split(qualify(ir.scan, j.on));
    if (!inScope.has(res) || m.resources[res]?.fields[field]?.ref !== j.to || inScope.has(j.to)) throw new BisqueError("undeclared join", []);
    const key = m.resources[j.to].key ?? "id";
    sql += ` LEFT JOIN ${from(j.to)} ON ${quoteIdent(j.to)}.${quoteIdent(key)} = ${quoteIdent(res)}.${quoteIdent(field)}`;
    inScope.add(j.to);
  }

  const scalar = (v: IRScalar): unknown => {
    let out: unknown = v;
    if (v && typeof v === "object" && "param" in v) {
      if (!opts.params || !(v.param in opts.params)) throw new BisqueError(`param "${v.param}" has no value`);
      out = opts.params[v.param];
    } else if (v && typeof v === "object" && "today" in v) {
      out = addDaysIso(opts.today ?? new Date().toISOString().slice(0, 10), v.today);
    }
    if (out !== null && typeof out === "object") throw new BisqueError("a query value must be text, a number, a boolean or null");
    return out;
  };

  const condSql = (c: IRCond) => {
    const { expr } = fieldType(c[0]);
    const op = c[1];
    if (op === "isNull") return `${expr} IS NULL`;
    if (op === "notNull") return `${expr} IS NOT NULL`;
    if (op === "match") throw new BisqueError("resolve match filters before compiling (runSql does)");
    const raw = c[2] as IRValue;
    if (op === "in" || op === "notIn") {
      const list = (Array.isArray(raw) ? raw : [raw]).map(scalar);
      const present = list.filter((x) => x !== null);
      const parts = [present.length ? `${expr} IN (${present.map(bind).join(", ")})` : "FALSE", ...(list.length > present.length ? [`${expr} IS NULL`] : [])];
      // COALESCE turns the unknown of a null field into false, so notIn keeps nulls as runIR does.
      const isIn = `COALESCE(${parts.join(" OR ")}, FALSE)`;
      return op === "in" ? isIn : `NOT ${isIn}`;
    }
    if (Array.isArray(raw)) throw new BisqueError(`${op} takes one value; use in for a list`);
    const v = scalar(raw);
    if (op === "=") return `${expr} IS NOT DISTINCT FROM ${bind(v)}`;
    if (op === "!=") return `${expr} IS DISTINCT FROM ${bind(v)}`;
    if (op === "<" || op === "<=" || op === ">" || op === ">=") return `${expr} ${op} ${bind(v)}`;
    throw new BisqueError(`unknown operator ${op}`);
  };
  const conds = (ir.where ?? []).map(condSql);
  if (conds.length) sql += ` WHERE ${conds.join(" AND ")}`;

  // Dates leave the database as YYYY-MM-DD text, the form the in-memory executor holds them in.
  const out = (expr: string, type: FieldType) => (type === "date" ? `to_char((${expr})::date, 'YYYY-MM-DD')` : expr);
  // A bucketed field is the first day of its period, grouped and returned as a date (weeks start on Monday in both).
  const read = (name: string): { expr: string; type: FieldType } => {
    const f = fieldType(name);
    const period = ir.bucket?.[name];
    if (!period) return f;
    if (!(BUCKETS as readonly string[]).includes(period)) throw new BisqueError(`unknown bucket ${period}`);
    if (f.type !== "date" && f.type !== "datetime") throw new BisqueError(`${name} is not a date`);
    return { expr: `date_trunc('${period}', (${f.expr})::date)::date`, type: "date" };
  };
  const columns: SqlColumn[] = [];
  const projections: string[] = [];
  const grouping = !!(ir.groupBy?.length || ir.measures?.length);
  if (grouping) {
    const groupExprs: string[] = [];
    for (const g of ir.groupBy ?? []) {
      const f = read(g);
      groupExprs.push(f.expr);
      projections.push(`${out(f.expr, f.type)} AS ${quoteIdent(g)}`);
      columns.push({ name: g, type: f.type });
    }
    for (const raw of ir.measures ?? []) {
      const { agg, field, as, where } = measureOf(raw);
      if (where?.some((c) => c[1] === "match")) throw new BisqueError("match is not allowed in a measure's filter");
      // Postgres aggregate FILTER: the same rows runIR keeps for the measure.
      const fl = where?.length ? ` FILTER (WHERE ${where.map(condSql).join(" AND ")})` : "";
      if (agg === "count" && field === "*") {
        projections.push(`count(*)${fl} AS ${quoteIdent(as)}`);
        columns.push({ name: as, type: "number", agg });
        continue;
      }
      const f = fieldType(field);
      const expr =
        agg === "sum"
          ? `COALESCE(sum(${f.expr})${fl}, 0)`
          : agg === "avg"
            ? `avg(${f.expr})${fl}`
            : agg === "count"
              ? `count(${f.expr})${fl}`
              : agg === "countDistinct"
                ? `count(DISTINCT ${f.expr})${fl}`
                : agg === "min"
                  ? out(`min(${f.expr})${fl}`, f.type)
                  : agg === "max"
                    ? out(`max(${f.expr})${fl}`, f.type)
                    : null;
      if (!expr) throw new BisqueError(`unknown aggregate ${agg}`);
      projections.push(`${expr} AS ${quoteIdent(as)}`);
      columns.push({ name: as, type: agg === "min" || agg === "max" ? f.type : "number", agg });
    }
    if (groupExprs.length) sql += ` GROUP BY ${groupExprs.join(", ")}`;
  } else {
    for (const s of ir.select ?? []) {
      const f = read(s);
      projections.push(`${out(f.expr, f.type)} AS ${quoteIdent(s)}`);
      columns.push({ name: s, type: f.type });
    }
  }
  if (!projections.length) throw new BisqueError("a query must select fields, or group and measure");

  const known = new Set(columns.map((c) => c.name));
  const order = (ir.orderBy ?? []).map(([col, dir]) => {
    if (!known.has(col)) throw new BisqueError(`order by an output column, not ${col}`);
    // Postgres already puts nulls last ascending and first descending, as runIR does; say so anyway.
    return `${quoteIdent(col)} ${dir === "desc" ? "DESC NULLS FIRST" : "ASC NULLS LAST"}`;
  });

  const limit = Math.min(ir.limit, scanRes.cap ?? MAX_ROWS, MAX_ROWS);
  if (!Number.isInteger(limit) || limit < 1) throw new BisqueError("limit must be a positive integer");
  // The window runs after GROUP BY and before LIMIT, so it counts output rows as runIR's `total` does.
  const text = `SELECT ${projections.join(", ")}, count(*) OVER () AS ${quoteIdent(TOTAL_COLUMN)} ${sql}${order.length ? ` ORDER BY ${order.join(", ")}` : ""} LIMIT ${bind(limit)}`;
  return { text, values, columns, limit };
}

const clean = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * Turns what a Postgres driver returns into what `runIR` returns: numbers
 * (drivers hand back `numeric` and `bigint` as text), ISO dates, and the
 * same rounding for sums and averages.
 */
export function normalizeRow(row: Row, columns: SqlColumn[]): Row {
  const out: Row = {};
  for (const c of columns) {
    let v = row[c.name];
    if (v === undefined) v = null;
    if (v !== null && c.type === "number") {
      const n = typeof v === "number" ? v : Number(v);
      v = c.agg === "sum" || c.agg === "avg" ? clean(n) : n;
    } else if (v instanceof Date) {
      v = c.type === "date" ? v.toISOString().slice(0, 10) : v.toISOString();
    }
    out[c.name] = v;
  }
  return out;
}
