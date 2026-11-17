import { BisqueError, MAX_ROWS, own, type Role } from "@bisque/core";
import { canRead, sharedFieldKeys, type ContractManifest, type FieldType } from "@bisque/contract";
import { applyCompute } from "./compute";
import { addDaysIso, type QueryResult } from "./execute";
import { resolveMatches } from "./match";
import { expandMetrics } from "./metrics";
import { type BucketUnit, measureOf, type IR, type IRCond, type IRScalar, type IRValue, type Row } from "./schema";
import { ServerQueryRequestSchema } from "./server";
import { type Column, validateIR, zodProblems } from "./validate";

/**
 * Running a query in the host's own database instead of over rows loaded into
 * memory: the server executor that comes after v1. The IR compiles to one
 * parameterized SELECT. Every value the IR carries becomes a bind parameter
 * and every name is checked against the contract and quoted, so the SQL text
 * holds nothing the request chose except names the contract declares.
 *
 * The host says where each resource's rows come from, already narrowed to the
 * signed-in tenant, with the `sql` tag: `from: (r) => sql\`select * from ${ident(r)} where tenant_id = ${tenant}\``.
 * Columns are the contract's field names. A resource whose columns are named
 * otherwise, or a derived one, is a view or a subquery in `from`.
 *
 * The result matches the in-memory executor's for the same rows, with three
 * caveats the tests pin down: text sorts by the database's collation, not
 * `localeCompare`; rows tied on every `orderBy` key may come in another order;
 * and dates compare as dates, so run the session in UTC to match the
 * in-memory executor's comparison of ISO strings.
 */

export type SqlDialect = "postgres" | "sqlite";

/** A piece of SQL with its bind values kept apart from its text. Build one with the `sql` tag. */
export type SqlFragment = { readonly strings: readonly string[]; readonly values: readonly unknown[] };

const FRAGMENT = Symbol("bisque.sql");
type Tagged = SqlFragment & { [FRAGMENT]: true };

/** `sql\`select * from cards where tenant_id = ${tenant}\``: interpolated values become bind parameters; interpolated fragments are spliced in. */
export function sql(strings: TemplateStringsArray | readonly string[], ...values: unknown[]): SqlFragment {
  return { strings: [...strings], values, [FRAGMENT]: true } as Tagged;
}

/** A quoted identifier, for table and column names chosen by the host (not by a request). */
export function ident(name: string): SqlFragment {
  return sql([quote(name)]);
}

const isFragment = (v: unknown): v is SqlFragment => !!v && typeof v === "object" && (v as Tagged)[FRAGMENT] === true;
const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** A whole table narrowed to rows where each column equals its value: `scopedTable("sales", { tenant_id: tenant })`. */
export function scopedTable(table: string, scope: Record<string, unknown>): SqlFragment {
  const keys = Object.keys(scope);
  if (!keys.length) throw new BisqueError("scopedTable needs at least one scope column, such as the tenant");
  // One string before each value and one after the last: `select … where "a" = `, ` and "b" = `, ``.
  const strings = keys.map((k, i) => `${i ? " and " : `select * from ${quote(table)} where `}${quote(k)} = `);
  return sql([...strings, ""], ...keys.map((k) => scope[k]));
}

export type CompiledSql = {
  text: string;
  values: unknown[];
  /** Rows the query may return: the IR's limit within the resource's cap. */
  limit: number;
};

export type SqlCompileOptions = {
  manifest: ContractManifest;
  /** Rows of a resource for the signed-in tenant. Called once per resource the query touches. */
  from: (resource: string) => SqlFragment;
  params?: Record<string, unknown>;
  /** ISO date used for `{today: n}`. Defaults to the current date. */
  today?: string;
  dialect?: SqlDialect;
};

/** Output column carrying the row count before the limit, through a window function. */
const TOTAL = "__bisque_total";

class Builder {
  text = "";
  values: unknown[] = [];
  constructor(readonly dialect: SqlDialect) {}
  raw(s: string) {
    this.text += s;
    return this;
  }
  bind(v: unknown) {
    if (isFragment(v)) return this.fragment(v);
    // SQLite has no boolean type: its drivers take 1 and 0.
    this.values.push(v instanceof Date ? v.toISOString() : this.dialect === "sqlite" && typeof v === "boolean" ? Number(v) : v);
    this.text += this.dialect === "postgres" ? `$${this.values.length}` : "?";
    return this;
  }
  fragment(f: SqlFragment) {
    if (!isFragment(f)) throw new BisqueError("from() must return a fragment built with the sql tag");
    f.strings.forEach((s, i) => {
      this.text += s;
      if (i < f.values.length) this.bind(f.values[i]);
    });
    return this;
  }
}

/**
 * Compiles a validated IR, with `match` filters already resolved, to one
 * SELECT. Use `serveSql`, which validates and resolves first, unless you
 * have done both yourself.
 */
export function compileSql(input: IR, o: SqlCompileOptions): CompiledSql {
  const m = o.manifest;
  const expanded = expandMetrics(input, m);
  if (expanded.problems.length) throw new BisqueError("query rejected", expanded.problems);
  const ir = expanded.ir;
  const dialect = o.dialect ?? "postgres";
  const scanRes = own(m.resources, ir.scan);
  if (!scanRes) throw new BisqueError(`unknown resource ${ir.scan}`);
  const alias = new Map<string, string>([[ir.scan, "t0"]]);
  // Every resource gets its alias before any column is named, since the select list may name joined fields.
  const joins = (ir.join ?? []).map((j) => {
    const dot = j.on.indexOf(".");
    const [res, field] = dot < 0 ? [ir.scan, j.on] : [j.on.slice(0, dot), j.on.slice(dot + 1)];
    if (!alias.has(res) || own(own(m.resources, res)?.fields, field)?.ref !== j.to || alias.has(j.to)) throw new BisqueError("undeclared join");
    const a = `t${alias.size}`;
    alias.set(j.to, a);
    return { ...j, alias: a };
  });

  const buckets = new Map((ir.bucket ?? []).map((b) => [b.as, b]));
  const col = (name: string): string => {
    const dot = name.indexOf(".");
    const b = dot < 0 ? buckets.get(name) : undefined;
    // A bucket is an expression over a declared field; its unit is one of five fixed words.
    if (b) return bucketSql(dialect, col(b.field), b.by);
    const [res, field] = dot < 0 ? [ir.scan, name] : [name.slice(0, dot), name.slice(dot + 1)];
    const a = alias.get(res);
    // validateIR has checked all of this; the checks stay so a bug elsewhere cannot put an undeclared name in the text.
    if (!a) throw new BisqueError(`${res} is not in the query`);
    if (!own(own(m.resources, res)?.fields, field)) throw new BisqueError(`${name} is not a declared field`);
    return `${a}.${quote(field)}`;
  };
  const value = (v: IRScalar) => {
    if (v && typeof v === "object" && "param" in v) {
      if (!o.params || !Object.hasOwn(o.params, v.param)) throw new BisqueError(`param "${v.param}" has no value`);
      return o.params[v.param];
    }
    if (v && typeof v === "object" && "today" in v) return addDaysIso(o.today ?? new Date().toISOString().slice(0, 10), v.today);
    return v;
  };

  const b = new Builder(dialect);
  /** One condition, null-safe like the in-memory comparison; values are always bound. */
  const cond = (c: IRCond) => {
    const f = col(c[0]);
    const op = c[1];
    if (op === "isNull" || op === "notNull") return void b.raw(`${f} is ${op === "isNull" ? "" : "not "}null`);
    if (op === "match") throw new BisqueError("resolve match filters before compiling (resolveMatches, or serveSql)");
    const raw = c[2] as IRValue;
    if (op === "in" || op === "notIn") {
      const list = (Array.isArray(raw) ? raw : [raw]).map(value);
      const nonNull = list.filter((x) => x != null);
      const hasNull = nonNull.length < list.length;
      // The in-memory executor keeps null fields for notIn and matches them for in only when the list holds null.
      b.raw("(");
      if (nonNull.length) {
        b.raw(`${f} ${op === "in" ? "in" : "not in"} (`);
        nonNull.forEach((x, k) => {
          if (k) b.raw(", ");
          b.bind(x);
        });
        b.raw(")");
      } else b.raw(op === "in" ? "1 = 0" : "1 = 1");
      if (op === "in" && hasNull) b.raw(` or ${f} is null`);
      if (op === "notIn") b.raw(hasNull ? ` and ${f} is not null` : ` or ${f} is null`);
      return void b.raw(")");
    }
    const v = value(raw as IRScalar);
    if (op === "=" || op === "!=") {
      // Null-safe, as the in-memory comparison is: null = null, and null != 'x'.
      const eq = dialect === "postgres" ? (op === "=" ? "is not distinct from" : "is distinct from") : op === "=" ? "is" : "is not";
      return void b.raw(`${f} ${eq} `).bind(v);
    }
    if (v == null) return void b.raw("1 = 0");
    b.raw(`${f} ${op} `).bind(v);
  };
  const conds = (cs: IRCond[]) =>
    cs.forEach((c, i) => {
      if (i) b.raw(" and ");
      b.raw("(");
      cond(c);
      b.raw(")");
    });

  const grouped = !!(ir.groupBy?.length || ir.measures?.length);
  // Written through the builder in order, since a filtered measure binds values inside the select list.
  const items: (() => void)[] = [];
  if (grouped) {
    for (const g of ir.groupBy ?? []) items.push(() => b.raw(`${col(g)} as ${quote(g)}`));
    for (const raw of ir.measures ?? []) {
      const { agg, field, as, where } = measureOf(raw);
      if (agg === "metric") throw new BisqueError(`metric ${field} was not expanded`);
      if (as === TOTAL) throw new BisqueError(`${TOTAL} is reserved`);
      const star = field === "*";
      const c = star ? "*" : col(field);
      items.push(() => {
        // A filtered measure aggregates "case when <filter> then <value> end": rows outside the filter add nothing.
        const arg = () => {
          if (!where?.length) return void b.raw(c);
          b.raw("case when ");
          conds(where);
          b.raw(` then ${star ? "1" : c} end`);
        };
        if (agg === "count" && star && !where?.length) return void b.raw(`count(*) as ${quote(as)}`);
        const open = agg === "sum" ? "coalesce(sum(" : agg === "countDistinct" ? "count(distinct " : `${agg}(`;
        b.raw(open);
        arg();
        b.raw(agg === "sum" ? `), 0) as ${quote(as)}` : `) as ${quote(as)}`);
      });
    }
  } else for (const s of ir.select ?? []) items.push(() => b.raw(`${col(s)} as ${quote(s)}`));
  items.push(() => b.raw(`count(*) over () as ${quote(TOTAL)}`));

  b.raw("select ");
  items.forEach((write, i) => {
    if (i) b.raw(", ");
    write();
  });
  b.raw(" from (").fragment(o.from(ir.scan)).raw(") as t0");
  for (const { on, to, alias: a } of joins) {
    const j = { on, to };
    // Many-to-one along a declared reference, as in the in-memory executor: a row keeps its place without a partner.
    b.raw(" left join (")
      .fragment(o.from(j.to))
      .raw(`) as ${a} on ${a}.${quote(own(m.resources, j.to)?.key ?? "id")} = ${col(j.on)}`);
  }

  const where = ir.where ?? [];
  where.forEach((c, i) => {
    b.raw(i ? " and " : " where ");
    cond(c);
  });

  if (ir.groupBy?.length) b.raw(` group by ${ir.groupBy.map(col).join(", ")}`);
  if (ir.orderBy?.length) b.raw(` order by ${ir.orderBy.map(([c, d]) => `${quote(c)} ${d} nulls ${d === "asc" ? "last" : "first"}`).join(", ")}`);
  const limit = Math.min(ir.limit, scanRes.cap ?? MAX_ROWS, MAX_ROWS);
  b.raw(` limit ${limit}`);
  return { text: b.text, values: b.values, limit };
}

/**
 * The start of a date's bucket as YYYY-MM-DD text, matching bucketDate in
 * memory: weeks start on Monday, and date-times are read in the session's
 * time zone (run it in UTC, as for comparisons).
 */
function bucketSql(dialect: SqlDialect, src: string, by: BucketUnit): string {
  if (dialect === "postgres") {
    const unit = { day: "day", week: "week", month: "month", quarter: "quarter", year: "year" }[by];
    return `to_char(date_trunc('${unit}', (${src})::timestamp), 'YYYY-MM-DD')`;
  }
  switch (by) {
    case "day":
      return `date(${src})`;
    case "week":
      return `date(${src}, '-' || ((cast(strftime('%w', ${src}) as integer) + 6) % 7) || ' days')`;
    case "month":
      return `strftime('%Y-%m-01', ${src})`;
    case "quarter":
      return `printf('%s-%02d-01', strftime('%Y', ${src}), ((cast(strftime('%m', ${src}) as integer) - 1) / 3) * 3 + 1)`;
    case "year":
      return `strftime('%Y-01-01', ${src})`;
  }
}

/** Runs SQL with bind values and returns plain row objects: `(text, values) => pool.query(text, values).then((r) => r.rows)`. */
export type SqlQuery = (text: string, values: unknown[]) => Promise<Row[]>;

const clean = (n: number) => Math.round(n * 1e6) / 1e6;

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/**
 * The calendar date a driver meant by a Date for a `date` column. node-postgres
 * builds it at local midnight and others at UTC midnight, so the reading
 * that lands on a midnight wins; otherwise the UTC date. Configuring the
 * driver to return dates as strings avoids the guess.
 */
export function calendarDate(d: Date): string {
  const utcMidnight = d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0 && d.getUTCMilliseconds() === 0;
  const localMidnight = d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0 && d.getMilliseconds() === 0;
  if (!utcMidnight && localMidnight) return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return d.toISOString().slice(0, 10);
}

/** Brings driver values back to what the in-memory executor returns: numbers, ISO dates, booleans. */
function normalize(v: unknown, type: FieldType | undefined): unknown {
  if (v == null) return null;
  if (type === "number") {
    const n = typeof v === "bigint" ? Number(v) : typeof v === "string" ? Number(v) : v;
    return typeof n === "number" && Number.isFinite(n) ? clean(n) : v;
  }
  if (type === "boolean") return typeof v === "number" ? v !== 0 : v;
  if (v instanceof Date) return type === "date" ? calendarDate(v) : v.toISOString();
  return v;
}

export type SqlServeOptions = {
  manifest: ContractManifest;
  /** From the host's session, never from the request. */
  role: Role;
  from: (resource: string) => SqlFragment;
  query: SqlQuery;
  dialect?: SqlDialect;
};

/**
 * `serveQuery` for a database: validates the request against the contract and
 * the session's role, resolves `match` names against the shared field's
 * values, then runs one SELECT. Nothing is loaded that the query does not ask for.
 */
export async function serveSql(input: unknown, o: SqlServeOptions): Promise<QueryResult> {
  const req = ServerQueryRequestSchema.safeParse(input);
  if (!req.success) throw new BisqueError("bad query request", zodProblems(req.error));
  const v = validateIR(req.data.ir, o.manifest, { role: o.role });
  if (!v.ok || !v.ir) throw new BisqueError("query rejected", v.problems);

  // match filters resolve against the field's own values, read like any shared field.
  const known = new Map<string, Row[]>();
  for (const c of v.ir.where ?? []) {
    if (c[1] !== "match") continue;
    const name = c[0].includes(".") ? c[0] : `${v.ir.scan}.${c[0]}`;
    const [res, field] = [name.slice(0, name.indexOf(".")), name.slice(name.indexOf(".") + 1)];
    const values = await distinctSql(o, res, field);
    known.set(res, [...(known.get(res) ?? []), ...values.map((x) => ({ [field]: x }))]);
  }
  const { ir, resolution } = resolveMatches(v.ir, (r) => known.get(r) ?? [], o.manifest);

  const today = req.data.today ?? new Date().toISOString().slice(0, 10);
  const q = compileSql(ir, { manifest: o.manifest, from: o.from, params: req.data.params, today, dialect: o.dialect });
  const raw = await o.query(q.text, q.values);
  const total = raw.length ? Number(raw[0][TOTAL]) : 0;
  const rows = raw.map((r) => {
    const out: Row = {};
    for (const [name, c] of Object.entries(v.columns) as [string, Column][]) out[name] = normalize(r[name], c.type);
    return out;
  });
  // Calculated columns are worked out here, over the rows returned, exactly as runIR does.
  return { rows: applyCompute(rows, ir.compute), total, truncated: total > rows.length, resolution };
}

async function distinctSql(o: Pick<SqlServeOptions, "manifest" | "from" | "query" | "dialect">, resource: string, field: string): Promise<string[]> {
  if (!own(own(o.manifest.resources, resource)?.fields, field)) throw new BisqueError(`${resource}.${field} is not a declared field`);
  const b = new Builder(o.dialect ?? "postgres");
  b.raw(`select distinct t0.${quote(field)} as v from (`)
    .fragment(o.from(resource))
    .raw(`) as t0 where t0.${quote(field)} is not null limit ${MAX_ROWS}`);
  const rows = await o.query(b.text, b.values);
  return [...new Set(rows.map((r) => String(r.v)))].sort((a, b) => a.localeCompare(b));
}

/** `serveDistinct` for a database: distinct values of a field the contract marks `values: "share"`. */
export async function serveSqlDistinct(resource: unknown, field: unknown, o: SqlServeOptions): Promise<string[]> {
  const key = `${String(resource)}.${String(field)}`;
  if (typeof resource !== "string" || typeof field !== "string" || !sharedFieldKeys(o.manifest).includes(key)) throw new BisqueError(`${key} is not a shared field`);
  if (!canRead(o.manifest, o.role, resource)) throw new BisqueError(`role ${o.role} cannot read ${resource}`);
  return distinctSql(o, resource, field);
}
