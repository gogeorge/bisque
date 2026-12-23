import { BisqueError, problem, type Role } from "@bisquejs/core";
import { canRead, sharedFieldKeys, type ContractManifest } from "@bisquejs/contract";
import { ServerQueryRequestSchema, condLeaves, resolveMatches, validateIR, type IR, type QueryResult, type Row } from "@bisquejs/ir";
import { TOTAL_COLUMN, compileSql, normalizeRow, scopedFrom, type Scope, type TableSource } from "./compile";
import { binder } from "./binder";
import { dialectOf, type SqlDialect } from "./dialect";

/**
 * The host's database, as Bisque needs it: one function that runs a
 * parameterised statement and returns its rows. Any driver fits:
 *
 *   node-postgres  (text, values) => pool.query(text, values).then((r) => r.rows)
 *   postgres.js    (text, values) => sql.unsafe(text, values)
 *   PGlite         (text, values) => db.query(text, values).then((r) => r.rows)
 *   mysql2         (text, values) => pool.query(text, values).then(([rows]) => rows)
 *   better-sqlite3 async (text, values) => db.prepare(text).all(...values)
 */
export type SqlQuery = (text: string, values: unknown[]) => Promise<Row[]>;

export type SqlDatabase = {
  query: SqlQuery;
  /** Which SQL to write. Postgres unless told otherwise. */
  dialect?: SqlDialect;
  /** Resource → table, view or subquery. A resource without an entry reads the table of the same name. */
  tables?: Record<string, TableSource>;
  /** The signed-in tenant's filter per resource, from the host's session; or `"database"` when RLS enforces it. */
  scope: Scope;
};

export type RunSqlOptions = SqlDatabase & {
  manifest: ContractManifest;
  params?: Record<string, unknown>;
  today?: string;
};

/** Distinct non-null values of one field for the scoped tenant, as text, sorted as `serveDistinct` sorts them. */
async function distinctValues(db: SqlDatabase, resource: string, field: string): Promise<string[]> {
  const d = dialectOf(db.dialect);
  const { bind, finish } = binder(d);
  const col = `${d.quote("r")}.${d.quote(field)}`;
  const from = scopedFrom(resource, db, bind, "r");
  const { text, values } = finish(`SELECT DISTINCT ${d.asText(d.name === "sqlite" ? `${col} COLLATE BINARY` : col)} AS ${d.quote("v")} FROM ${from} WHERE ${col} IS NOT NULL`);
  const rows = await db.query(text, values);
  return rows.map((r) => String(r.v)).sort((a, b) => a.localeCompare(b));
}

/**
 * Runs a validated IR in the host's database and returns what `runIR` would
 * return over the same rows. `match` filters are resolved first, against the
 * field's distinct values for this tenant, exactly as in the browser.
 */
export async function runSql(ir: IR, opts: RunSqlOptions): Promise<QueryResult> {
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  let resolved = ir;
  let resolution: QueryResult["resolution"] = [];
  const matches = condLeaves(ir.where).filter((c) => c[1] === "match");
  if (matches.length) {
    // Fetch each matched field's values once, then let the shared resolver decide.
    const known = new Map<string, Row[]>();
    for (const c of matches) {
      const name = c[0].includes(".") ? c[0] : `${ir.scan}.${c[0]}`;
      const dot = name.indexOf(".");
      const [resource, field] = [name.slice(0, dot), name.slice(dot + 1)];
      if (!opts.manifest.resources[resource]?.fields[field]) throw new BisqueError(`unknown field ${name}`);
      const rows = known.get(resource) ?? [];
      for (const v of await distinctValues(opts, resource, field)) rows.push({ [field]: v });
      known.set(resource, rows);
    }
    ({ ir: resolved, resolution } = resolveMatches(ir, (r) => known.get(r) ?? [], opts.manifest));
  }
  const q = compileSql(resolved, { ...opts, today });
  const raw = await opts.query(q.text, q.values);
  const total = raw.length ? Number(raw[0][TOTAL_COLUMN]) : 0;
  return { rows: raw.map((r) => normalizeRow(r, q.columns)), total, truncated: total > q.limit, resolution };
}

export type ServeSqlOptions = SqlDatabase & {
  manifest: ContractManifest;
  /** From the host's session, never from the request. */
  role: Role;
};

/**
 * `serveQuery` for hosts whose data is in Postgres, MySQL or SQLite: the same request, the
 * same validation against the contract and the session's role, then one
 * statement in the database instead of loading whole resources. Rows go only
 * to the host's page, never to the conductor.
 */
export async function serveSqlQuery(input: unknown, opts: ServeSqlOptions): Promise<QueryResult> {
  const req = ServerQueryRequestSchema.safeParse(input);
  if (!req.success)
    throw new BisqueError(
      "bad query request",
      req.error.issues.map((i) => problem(i.path.join("."), "schema", i.message)),
    );
  const v = validateIR(req.data.ir, opts.manifest, { role: opts.role });
  if (!v.ok || !v.ir) throw new BisqueError("query rejected", v.problems);
  return runSql(v.ir, { ...opts, params: req.data.params, today: req.data.today });
}

/** `serveDistinct` over the database: values of a field the contract marks `values: "share"`; refuses any other field. */
export async function serveSqlDistinct(resource: unknown, field: unknown, opts: ServeSqlOptions): Promise<string[]> {
  const key = `${String(resource)}.${String(field)}`;
  if (typeof resource !== "string" || typeof field !== "string" || !sharedFieldKeys(opts.manifest).includes(key)) throw new BisqueError(`${key} is not a shared field`);
  if (!canRead(opts.manifest, opts.role, resource)) throw new BisqueError(`role ${opts.role} cannot read ${resource}`);
  return distinctValues(opts, resource, field);
}
