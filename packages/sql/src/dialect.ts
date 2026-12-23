import { BisqueError } from "@bisquejs/core";
import type { FieldType } from "@bisquejs/contract";
import type { Bucket } from "@bisquejs/ir";

/**
 * Which database the statement is for. `mysql` means MySQL 8.0.17 or later;
 * `sqlite` means SQLite 3.39 or later built with its math functions, as
 * better-sqlite3 and node:sqlite are.
 */
export type SqlDialect = "postgres" | "mysql" | "sqlite";

/**
 * Where the three databases differ. The aim everywhere is what `runIR`
 * returns over the same rows, so text compares exactly (MySQL's usual
 * collations would say "Nordic" = "nordic"), weeks start on Monday, and nulls
 * sort last ascending.
 */
export type Dialect = {
  name: SqlDialect;
  quote(name: string): string;
  /** `$1…$n`, or `?` with one value per mark in reading order. */
  placeholders: "numbered" | "positional";
  /** A value as the driver should send it for a field of this type. */
  value(v: unknown, type: FieldType): unknown;
  /** An expression to compare or group by exactly. */
  exact(expr: string, type: FieldType): string;
  asText(expr: string): string;
  equal(expr: string, type: FieldType, mark: string, v: unknown): string;
  differs(expr: string, type: FieldType, mark: string): string;
  contains(expr: string, mark: string): string;
  /** `column = value` for the tenant filter, which must never match a neighbour. */
  scoped(column: string, bind: (v: unknown) => string, v: unknown): string;
  joined(to: string, from: string): string;
  /** A date leaving the database as `YYYY-MM-DD` text, a date-time as ISO text where the driver would not do it. */
  output(expr: string, type: FieldType): string;
  bucket(expr: string, period: Bucket): string;
  /** `aggregate(x) FILTER (WHERE …)`; without it, the filter moves into a CASE around x. */
  filter: boolean;
  nullsOrder: boolean;
  /** Null when the database has no `percentile_cont`; the compiler then ranks rows itself. */
  percentile: ((expr: string, mark: string) => string) | null;
  stddev(agg: (inner: (x: string) => string, fn: string) => string): string;
  /** MySQL's prepared statements do not take a bound LIMIT from every driver; the number is checked and written in. */
  inlineLimit: boolean;
};

const quoteWith = (q: string) => (name: string) => {
  if (!name || name.includes("\0")) throw new BisqueError(`bad SQL identifier ${JSON.stringify(name)}`);
  return `${q}${name.split(q).join(q + q)}${q}`;
};

const isText = (t: FieldType) => t === "string" || t === "enum";

/** MySQL and SQLite convert between types quietly ('12abc' = 12 in MySQL), so a value is made the field's type before it is sent. */
function typed(v: unknown, type: FieldType): unknown {
  if (v === null || v === undefined) return null;
  if (isText(type) || type === "date" || type === "datetime") return String(v);
  if (type === "number") {
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : Number.NaN;
    if (!Number.isFinite(n)) throw new BisqueError("a number field compares only with a number");
    return n;
  }
  if (type === "boolean") return v === true || v === "true" || v === 1 ? 1 : 0;
  return typeof v === "boolean" ? Number(v) : v;
}

const postgres: Dialect = {
  name: "postgres",
  quote: quoteWith('"'),
  placeholders: "numbered",
  value: (v) => v,
  exact: (e) => e,
  asText: (e) => `${e}::text`,
  equal: (e, _t, mark) => `${e} IS NOT DISTINCT FROM ${mark}`,
  differs: (e, _t, mark) => `${e} IS DISTINCT FROM ${mark}`,
  // position() rather than LIKE, so % and _ in the user's text are plain characters.
  contains: (e, mark) => `COALESCE(position(lower(${mark}) in lower((${e})::text)) > 0, FALSE)`,
  scoped: (c, bind, v) => `${c} = ${bind(v)}`,
  joined: (to, from) => `${to} = ${from}`,
  output: (e, t) => (t === "date" ? `to_char((${e})::date, 'YYYY-MM-DD')` : e),
  bucket: (e, period) => `date_trunc('${period}', (${e})::date)::date`,
  filter: true,
  nullsOrder: true,
  percentile: (e, mark) => `percentile_cont(${mark}::float8) WITHIN GROUP (ORDER BY ${e})`,
  stddev: (agg) => agg((x) => x, "stddev_samp"),
  inlineLimit: false,
};

const myText = (e: string) => `CONVERT(${e} USING utf8mb4) COLLATE utf8mb4_0900_bin`;
const ISO_DATETIME = /^(\d{4}-\d{2}-\d{2})T.*(Z|[+-]\d{2}:?\d{2})$/;

const mysql: Dialect = {
  name: "mysql",
  quote: quoteWith("`"),
  placeholders: "positional",
  value(v, type) {
    const x = typed(v, type);
    // MySQL reads no "Z". DATETIME columns are taken to hold UTC.
    if (type === "datetime" && typeof x === "string" && ISO_DATETIME.test(x)) return new Date(x).toISOString().replace("T", " ").replace("Z", "");
    return x;
  },
  exact: (e, t) => (isText(t) ? myText(e) : e),
  asText: myText,
  // The plain comparison lets an index narrow the rows; the exact one decides.
  equal: (e, t, mark, v) => (v === null ? `${e} IS NULL` : isText(t) ? `(${e} = ${mark} AND ${myText(e)} = ${mark})` : `${e} = ${mark}`),
  differs: (e, t, mark) => `NOT (${mysql.exact(e, t)} <=> ${mark})`,
  contains: (e, mark) => `COALESCE(LOCATE(LOWER(${mark}), LOWER(${myText(e)})) > 0, FALSE)`,
  scoped(c, bind, v) {
    if (typeof v !== "string" && typeof v !== "number" && typeof v !== "bigint") return `${c} = ${bind(v)}`;
    // Compared as text as well: to MySQL a text column holding '12abc' equals the number 12.
    return `${c} = ${bind(v)} AND ${myText(c)} = ${bind(String(v))}`;
  },
  joined: (to, from) => `${to} = ${from} AND ${myText(to)} = ${myText(from)}`,
  output: (e, t) => (t === "date" ? `DATE_FORMAT(${e}, '%Y-%m-%d')` : t === "datetime" ? `DATE_FORMAT(${e}, '%Y-%m-%dT%H:%i:%s.%fZ')` : e),
  bucket(e, period) {
    if (period === "week") return `DATE_SUB(DATE(${e}), INTERVAL WEEKDAY(${e}) DAY)`;
    if (period === "quarter") return `(MAKEDATE(YEAR(${e}), 1) + INTERVAL (QUARTER(${e}) - 1) QUARTER)`;
    if (period === "year") return `MAKEDATE(YEAR(${e}), 1)`;
    if (period === "month") return `DATE_SUB(DATE(${e}), INTERVAL (DAYOFMONTH(${e}) - 1) DAY)`;
    return `DATE(${e})`;
  },
  filter: false,
  nullsOrder: false,
  percentile: null,
  stddev: (agg) => agg((x) => x, "STDDEV_SAMP"),
  inlineLimit: true,
};

const sqlite: Dialect = {
  name: "sqlite",
  quote: quoteWith('"'),
  placeholders: "positional",
  value: typed,
  // Exact is SQLite's default; saying so covers columns declared COLLATE NOCASE.
  exact: (e, t) => (isText(t) ? `${e} COLLATE BINARY` : e),
  asText: (e) => `CAST(${e} AS TEXT)`,
  equal: (e, t, mark) => `${sqlite.exact(e, t)} IS ${mark}`,
  differs: (e, t, mark) => `${sqlite.exact(e, t)} IS NOT ${mark}`,
  contains: (e, mark) => `COALESCE(instr(lower(CAST(${e} AS TEXT)), lower(${mark})) > 0, FALSE)`,
  scoped: (c, bind, v) => `${c}${typeof v === "string" ? " COLLATE BINARY" : ""} = ${bind(v)}`,
  joined: (to, from) => `${to} COLLATE BINARY = ${from}`,
  output: (e, t) => (t === "date" ? `strftime('%Y-%m-%d', ${e})` : e),
  bucket(e, period) {
    if (period === "week") return `date(${e}, 'weekday 0', '-6 days')`;
    if (period === "quarter") return `date(${e}, 'start of year', '+' || (((CAST(strftime('%m', ${e}) AS INTEGER) - 1) / 3) * 3) || ' months')`;
    if (period === "year") return `date(${e}, 'start of year')`;
    if (period === "month") return `date(${e}, 'start of month')`;
    return `date(${e})`;
  },
  filter: true,
  nullsOrder: true,
  percentile: null,
  // SQLite has no stddev: the sample formula from sums, clamped because float error can dip below zero.
  stddev(agg) {
    const n = agg((x) => x, "count");
    const s = agg((x) => `1.0 * ${x}`, "sum");
    return `CASE WHEN ${n} > 1 THEN sqrt(max(0.0, (${agg((x) => `1.0 * ${x} * ${x}`, "sum")} - ${s} * ${s} / ${n}) / (${n} - 1))) END`;
  },
  inlineLimit: false,
};

const DIALECTS: Record<SqlDialect, Dialect> = { postgres, mysql, sqlite };

export function dialectOf(name: SqlDialect = "postgres"): Dialect {
  const d = Object.hasOwn(DIALECTS, name) ? DIALECTS[name] : undefined;
  if (!d) throw new BisqueError(`unknown SQL dialect ${String(name)}; use ${Object.keys(DIALECTS).join(", ")}`);
  return d;
}
