import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { PGlite } from "@electric-sql/pglite";
import { toManifest, type FieldType } from "@bisquejs/contract";
import { memoryExecutor, serveDistinct, serveQuery, validateIR, type IR, type QueryResult, type Row } from "@bisquejs/ir";
import { runAutomation, type Automation, type AutomationMessage } from "@bisquejs/spec";
import { contract, derivedResources, expiringDraft, sankeyDraft, sankeyRefinedDraft, seedStore, DEMO_TODAY, type Store } from "../../../examples/4caster-fixture/src";
import { compileSql, runSql, serveSqlDistinct, serveSqlQuery, type SqlDatabase } from "../src";

const m = toManifest(contract);
/** Two tenants in the same tables with the same ids, so an unscoped read or join would show. */
const stores: Record<string, Store> = { t1: seedStore({ today: DEMO_TODAY }), t2: seedStore({ today: DEMO_TODAY, seed: 7 }) };
const rowsOf = (store: Store, r: string): Row[] => (derivedResources as Record<string, (s: Store) => Row[]>)[r]?.(store) ?? (store as unknown as Record<string, Row[]>)[r] ?? [];

// All three ways a resource can live: a table of its name, a schema-qualified table, a host-written subquery.
const tables: SqlDatabase["tables"] = { key_accounts: "app.accounts", sales: "sales_view", stock_lots: { sql: "SELECT * FROM lots WHERE NOT archived" } };
const physical: Record<string, string> = { key_accounts: "app.accounts", sales: "sales_view", stock_lots: "lots" };

const SQL_TYPE: Record<FieldType, string> = {
  string: "text",
  number: "double precision",
  boolean: "boolean",
  date: "date",
  datetime: "timestamptz",
  enum: "text",
  array: "jsonb",
  object: "jsonb",
  unknown: "jsonb",
};

let db: PGlite;
const query = vi.fn(async (text: string, values: unknown[]) => (await db.query<Row>(text, values)).rows);
const dbFor = (tenant: string): SqlDatabase => ({ query, tables, scope: () => ({ tenant_id: tenant }) });

beforeAll(async () => {
  db = new PGlite();
  await db.exec("CREATE SCHEMA app");
  for (const [name, res] of Object.entries(m.resources)) {
    const table = (physical[name] ?? name)
      .split(".")
      .map((p) => `"${p}"`)
      .join(".");
    // Money as numeric, which drivers return as text, to prove the result is normalised.
    const cols = Object.entries(res.fields).map(([f, d]) => `"${f}" ${f === "value_ron" ? "numeric(14,2)" : SQL_TYPE[d.type]}`);
    const extra = name === "stock_lots" ? [`"archived" boolean NOT NULL DEFAULT false`] : [];
    await db.exec(`CREATE TABLE ${table} ("tenant_id" text NOT NULL, ${[...cols, ...extra].join(", ")})`);
    const fields = Object.keys(res.fields);
    for (const [tenant, store] of Object.entries(stores)) {
      const rows = rowsOf(store, name);
      for (let i = 0; i < rows.length; i += 400) {
        const chunk = rows.slice(i, i + 400);
        const values: unknown[] = [];
        const tuples = chunk.map((r) => `(${[tenant, ...fields.map((f) => r[f] ?? null)].map((v) => `$${values.push(v)}`).join(", ")})`);
        await db.query(`INSERT INTO ${table} ("tenant_id", ${fields.map((f) => `"${f}"`).join(", ")}) VALUES ${tuples.join(", ")}`, values);
      }
    }
    // An archived lot the subquery hides; the in-memory side never sees it either.
    if (name === "stock_lots") await db.query(`INSERT INTO lots VALUES ('t1', 'lot_x', 'p_01', 999, '2026-11-03', true)`);
  }
});
afterAll(() => db?.close());

const memory = (tenant: string, ir: IR, params: Record<string, unknown> = {}) =>
  memoryExecutor(() => stores[tenant], derivedResources).run(ir, { manifest: m, params, today: DEMO_TODAY });
const sql = (tenant: string, ir: IR, params: Record<string, unknown> = {}) => runSql(ir, { ...dbFor(tenant), manifest: m, params, today: DEMO_TODAY });

const key = (r: Row) => JSON.stringify(Object.entries(r));
const sorted = (rows: Row[]) => rows.map(key).sort();

/**
 * The SQL result is the in-memory one: same rows (as a multiset, since ties
 * may come back in another order), same total, same truncation, same match
 * resolution, and rows ordered by the query's numeric keys.
 */
function expectSame(got: QueryResult, want: QueryResult, ir: IR) {
  expect(got.total).toBe(want.total);
  expect(got.truncated).toBe(want.truncated);
  expect(got.resolution).toEqual(want.resolution);
  expect(got.rows.length).toBe(want.rows.length);
  if (!want.truncated) expect(sorted(got.rows)).toEqual(sorted(want.rows));
  for (const [col, dir] of ir.orderBy ?? []) {
    const nums = got.rows.map((r) => r[col]).filter((v): v is number => typeof v === "number");
    expect(nums).toEqual([...nums].sort((a, b) => (dir === "asc" ? a - b : b - a)));
    break; // only the first key orders the whole list
  }
}

const reference: [string, IR, Record<string, unknown>][] = [
  ["Listing 3 (sankey)", sankeyDraft.body.data as unknown as IR, { month: "2026-09-01" }],
  ["Flow A refined (match)", sankeyRefinedDraft.body.data as unknown as IR, { month: "2026-10-01" }],
  ["Flow B (expiring lots, {today})", expiringDraft.body.data as unknown as IR, {}],
];

const cases: [string, IR][] = [
  ["nullable != keeps nulls", { scan: "products", where: [["brand", "!=", "Nordic"]], select: ["id", "brand"], orderBy: [["id", "asc"]], limit: 100 }],
  ["isNull / notNull", { scan: "products", where: [["brand", "notNull"]], select: ["id"], limit: 100 }],
  ["in with a null, notIn keeps nulls", { scan: "products", where: [["brand", "notIn", ["Nordic", null]]], select: ["id", "brand"], limit: 100 }],
  [
    "in on a joined field",
    { scan: "order_lines", join: [{ on: "key_account_id", to: "key_accounts" }], where: [["key_accounts.code", "in", ["METRO", "KFL"]]], select: ["id"], limit: 5000 },
  ],
  ["empty in", { scan: "products", where: [["id", "in", []]], select: ["id"], limit: 10 }],
  [
    "dates against {today} and as output",
    { scan: "order_lines", where: [["delivery_date", ">=", { today: -30 }]], select: ["id", "delivery_date", "qty_pieces"], orderBy: [["id", "asc"]], limit: 5000 },
  ],
  ["truncated with a total", { scan: "order_lines", select: ["id", "qty_pieces"], orderBy: [["qty_pieces", "desc"]], limit: 7 }],
  [
    "aggregates over nothing",
    {
      scan: "sales",
      where: [["month", "=", "1999-01-01"]],
      measures: [
        { sum: "value_ron", as: "s" },
        { avg: "value_ron", as: "a" },
        { count: "*", as: "n" },
        { min: "month", as: "lo" },
      ],
      limit: 1,
    },
  ],
  [
    "group by a date with min/max",
    {
      scan: "order_lines",
      groupBy: ["month"],
      measures: [
        { count: "*", as: "n" },
        { countDistinct: "product_id", as: "products" },
        { min: "delivery_date", as: "first" },
        { max: "delivery_date", as: "last" },
        { avg: "qty_pieces", as: "avg" },
      ],
      orderBy: [["n", "desc"]],
      limit: 50,
    },
  ],
  [
    "booleans on a joined resource",
    {
      scan: "sales",
      join: [{ on: "product_id", to: "products" }],
      where: [["products.active", "=", false]],
      groupBy: ["products.name"],
      measures: [{ sum: "value_ron", as: "v" }],
      orderBy: [["v", "desc"]],
      limit: 100,
    },
  ],
  ["group without measures", { scan: "products", groupBy: ["brand"], limit: 50 }],
  ["count of a nullable field", { scan: "products", measures: [{ count: "brand", as: "with_brand" }], limit: 1 }],
  [
    "a date grouped by month, week, quarter and year",
    {
      scan: "order_lines",
      groupBy: ["delivery_date"],
      bucket: { delivery_date: "month" },
      measures: [{ sum: "qty_pieces", as: "pieces" }],
      orderBy: [["delivery_date", "asc"]],
      limit: 50,
    },
  ],
  ["weeks start on Monday", { scan: "order_lines", groupBy: ["delivery_date"], bucket: { delivery_date: "week" }, measures: [{ count: "*", as: "n" }], limit: 200 }],
  ["quarters", { scan: "order_lines", groupBy: ["delivery_date"], bucket: { delivery_date: "quarter" }, measures: [{ count: "*", as: "n" }], limit: 50 }],
  ["years, in a plain select", { scan: "stock_lots", select: ["id", "expiry_date"], bucket: { expiry_date: "year" }, orderBy: [["id", "asc"]], limit: 500 }],
  [
    "measures with their own filters",
    {
      scan: "sales",
      join: [{ on: "key_account_id", to: "key_accounts" }],
      groupBy: ["month"],
      measures: [
        { sum: "value_ron", as: "metro", where: [["key_accounts.name", "=", "Metro"]] },
        { sum: "value_ron", as: "rest", where: [["key_accounts.name", "!=", "Metro"]] },
        { count: "*", as: "big", where: [["qty_pieces", ">=", 100]] },
        { max: "qty_pieces", as: "most", where: [["key_accounts.name", "in", ["Metro", "TABAC"]]] },
        { sum: "value_ron", as: "none", where: [["qty_pieces", "<", 0]] },
      ],
      orderBy: [["month", "asc"]],
      limit: 50,
    },
  ],
  [
    "any and all groups",
    {
      scan: "products",
      where: [
        {
          any: [
            ["brand", "=", "Nordic"],
            {
              all: [
                ["active", "=", true],
                ["brand", "isNull"],
              ],
            },
          ],
        },
      ],
      select: ["id", "brand", "active"],
      orderBy: [["id", "asc"]],
      limit: 500,
    },
  ],
  [
    "contains and notContains, any case",
    {
      scan: "products",
      where: [
        ["name", "contains", "A"],
        ["brand", "notContains", "nord"],
      ],
      select: ["id", "name", "brand"],
      limit: 500,
    },
  ],
  ["contains treats % and _ as text", { scan: "products", where: [["name", "contains", "%_"]], select: ["id"], limit: 50 }],
  [
    "having on a measure, with a group",
    {
      scan: "sales",
      groupBy: ["product_id"],
      measures: [
        { sum: "value_ron", as: "v" },
        { count: "*", as: "n" },
      ],
      having: [
        {
          any: [
            ["v", ">", 20000],
            ["n", "<", 3],
          ],
        },
      ],
      orderBy: [["v", "desc"]],
      limit: 100,
    },
  ],
  ["having without groupBy (a threshold)", { scan: "sales", measures: [{ sum: "value_ron", as: "total" }], having: [["total", ">", 1]], limit: 1 }],
  ["having that removes everything", { scan: "sales", measures: [{ sum: "value_ron", as: "total" }], having: [["total", "<", 0]], limit: 1 }],
  [
    "median, 90th percentile and standard deviation",
    {
      scan: "order_lines",
      groupBy: ["month"],
      measures: [
        { percentile: "qty_pieces", p: 0.5, as: "median" },
        { percentile: "qty_pieces", p: 0.9, as: "p90" },
        { stddev: "qty_pieces", as: "sd" },
        { percentile: "qty_pieces", p: 0.5, as: "big_median", where: [["qty_pieces", ">", 50]] },
      ],
      orderBy: [["month", "asc"]],
      limit: 50,
    },
  ],
];

const withParams: [string, IR, Record<string, unknown>][] = [
  ["an empty optional param drops its condition", { scan: "products", where: [["name", "contains", { param: "q", optional: true }]], select: ["id"], limit: 500 }, { q: "" }],
  ["a set optional param filters", { scan: "products", where: [["name", "contains", { param: "q", optional: true }]], select: ["id"], limit: 500 }, { q: "a" }],
  [
    "an optional param inside any leaves the rest of the group",
    {
      scan: "products",
      where: [
        {
          any: [
            ["brand", "=", "Nordic"],
            ["name", "contains", { param: "q", optional: true }],
          ],
        },
      ],
      select: ["id"],
      limit: 500,
    },
    { q: null },
  ],
  [
    "a date range read by part, one end open",
    {
      scan: "order_lines",
      where: [
        ["delivery_date", ">=", { param: "period", part: "from", optional: true }],
        ["delivery_date", "<=", { param: "period", part: "to", optional: true }],
      ],
      select: ["id"],
      limit: 5000,
    },
    { period: { from: "2026-10-01", to: null } },
  ],
];

describe("runSql matches the in-memory executor", () => {
  for (const [name, ir, params] of withParams) {
    it(name, async () => {
      expect(validateIR(ir, m, { params: { q: "string", period: "range" } }).problems).toEqual([]);
      expectSame(await sql("t1", ir, params), await memory("t1", ir, params), ir);
    });
  }
  for (const [name, ir, params] of reference) {
    it(name, async () => {
      expect(validateIR(ir, m).problems).toEqual([]);
      const want = await memory("t1", ir, params);
      expect(want.rows.length).toBeGreaterThan(0);
      expectSame(await sql("t1", ir, params), want, ir);
    });
  }
  for (const [name, ir] of cases) {
    it(name, async () => {
      expect(validateIR(ir, m).problems).toEqual([]);
      expectSame(await sql("t1", ir), await memory("t1", ir), ir);
    });
  }

  it("orders exactly on a unique key, through a truncation", async () => {
    const ir: IR = { scan: "order_lines", select: ["id", "qty_pieces"], orderBy: [["id", "desc"]], limit: 12 };
    const [got, want] = [await sql("t1", ir), await memory("t1", ir)];
    expect(got.rows).toEqual(want.rows);
    expect(got).toMatchObject({ truncated: true, total: want.total });
  });

  it("returns numbers for numeric columns and counts, and YYYY-MM-DD for dates", async () => {
    const res = await sql("t1", reference[2][1]);
    expect(typeof res.rows[0].pieces).toBe("number");
    expect(res.rows[0].earliest).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const sums = await sql("t1", sankeyDraft.body.data as unknown as IR, { month: "2026-09-01" });
    expect(typeof sums.rows[0].value).toBe("number");
  });

  it("matches on random queries (property)", async () => {
    const scans = ["sales", "order_lines"] as const;
    const condArb = fc.oneof(
      fc.constant(["month", "=", "2026-09-01"]),
      fc.constant(["month", "in", ["2026-08-01", "2026-10-01"]]),
      fc.constant(["qty_pieces", ">", 100]),
      fc.constant(["qty_pieces", "<=", 48]),
      fc.constant(["products.brand", "isNull"]),
      fc.constant(["products.brand", "!=", "Nordic"]),
      fc.constant(["products.active", "=", true]),
      fc.constant(["key_accounts.name", "match", ["metro", "kauf"]]),
      fc.constant(["key_accounts.code", "notIn", ["PROFI"]]),
    );
    const groupArb = fc.subarray(["month", "key_accounts.name", "products.name", "products.brand", "products.active"], { maxLength: 3 });
    const measureArb = fc.subarray(
      [
        { sum: "qty_pieces", as: "pieces" },
        { count: "*", as: "n" },
        { countDistinct: "products.id", as: "products_n" },
        { max: "qty_pieces", as: "biggest" },
        { avg: "qty_pieces", as: "mean" },
      ],
      { minLength: 1 },
    );
    const irArb = fc.record({
      scan: fc.constantFrom(...scans),
      where: fc.array(condArb, { maxLength: 3 }),
      groupBy: groupArb,
      measures: measureArb,
      limit: fc.integer({ min: 1, max: 400 }),
      tenant: fc.constantFrom("t1", "t2"),
    });
    await fc.assert(
      fc.asyncProperty(irArb, async ({ tenant, ...raw }) => {
        const ir = {
          ...raw,
          join: [
            { on: "product_id", to: "products" },
            { on: "key_account_id", to: "key_accounts" },
          ],
          orderBy: [[raw.measures[0].as, "desc"]],
        } as IR;
        expect(validateIR(ir, m).problems).toEqual([]);
        expectSame(await sql(tenant, ir), await memory(tenant, ir), ir);
      }),
      { numRuns: 80 },
    );
  });
});

describe("custody and scoping", () => {
  it("sends every value as a parameter, never in the statement text", () => {
    const ir: IR = { scan: "products", where: [["name", "=", "x'); DROP TABLE products; --"]], select: ["id"], limit: 5 };
    const q = compileSql(ir, { manifest: m, scope: () => ({ tenant_id: "t1" }) });
    expect(q.text).not.toContain("DROP");
    expect(q.text).not.toContain("t1");
    expect(q.values).toEqual(["t1", "x'); DROP TABLE products; --", 5]);
  });

  it("scopes every touched resource, joins included", async () => {
    const ir = sankeyDraft.body.data as unknown as IR;
    const params = { month: "2026-09-01" };
    for (const t of ["t1", "t2"]) expectSame(await sql(t, ir, params), await memory(t, ir, params), ir);
    const [a, b] = [await sql("t1", ir, params), await sql("t2", ir, params)];
    expect(sorted(a.rows)).not.toEqual(sorted(b.rows));
  });

  it("fails closed when the scope gives no filter", async () => {
    const ir: IR = { scan: "products", select: ["id"], limit: 5 };
    await expect(runSql(ir, { query, manifest: m, scope: () => ({}) })).rejects.toThrow(/no tenant filter/);
  });

  it('adds no filter for scope "database", which leaves tenancy to RLS', () => {
    const q = compileSql({ scan: "products", select: ["id"], limit: 5 }, { manifest: m, scope: "database" });
    expect(q.text).toBe('SELECT "products"."id" AS "id", count(*) OVER () AS "bisque:total" FROM "products" AS "products" LIMIT $1');
  });

  it("refuses a match inside a measure's filter", () => {
    expect(() =>
      compileSql({ scan: "products", measures: [{ count: "*", as: "n", where: [["name", "match", ["x"]]] }], limit: 1 }, { manifest: m, scope: () => ({ tenant_id: "t1" }) }),
    ).toThrow(/match/);
  });

  it("refuses an unresolved match, an undeclared join and a field outside the contract", () => {
    const scope = () => ({ tenant_id: "t1" });
    expect(() => compileSql({ scan: "products", where: [["name", "match", "x"]], select: ["id"], limit: 1 }, { manifest: m, scope })).toThrow(/match/);
    expect(() => compileSql({ scan: "sales", join: [{ on: "month", to: "products" }], select: ["id"], limit: 1 }, { manifest: m, scope })).toThrow(/undeclared join/);
    expect(() => compileSql({ scan: "products", select: ["sku"], limit: 1 }, { manifest: m, scope })).toThrow(/unknown field/);
  });
});

describe("serveSqlQuery and serveSqlDistinct", () => {
  const opts = { ...dbFor("t1"), manifest: m, role: "member" };
  const load = async (r: string) => rowsOf(stores.t1, r);

  it("answers what serveQuery answers", async () => {
    const body = { ir: sankeyRefinedDraft.body.data, params: { month: "2026-08-01" }, today: DEMO_TODAY };
    const want = await serveQuery(body, { manifest: m, role: "member", load });
    expectSame(await serveSqlQuery(body, opts), want, body.ir as unknown as IR);
  });

  it("validates before touching the database", async () => {
    query.mockClear();
    await expect(serveSqlQuery({ ir: { scan: "sales", join: [{ on: "month", to: "products" }], select: ["id"], limit: 5 } }, opts)).rejects.toThrow(/rejected/);
    await expect(serveSqlQuery({ ir: { scan: "sales", select: ["id"], limit: 50_000 } }, opts)).rejects.toThrow(/rejected/);
    await expect(serveSqlQuery({ ir: {}, sql: "select 1" }, opts)).rejects.toThrow(/bad query request/);
    expect(query).not.toHaveBeenCalled();
  });

  it("serves shared values only", async () => {
    expect(await serveSqlDistinct("key_accounts", "name", opts)).toEqual(await serveDistinct("key_accounts", "name", { manifest: m, role: "member", load }));
    await expect(serveSqlDistinct("products", "name", opts)).rejects.toThrow(/not a shared field/);
  });
});

describe("runAutomation with query", () => {
  const automation: Automation = {
    kind: "automation",
    title: { en: "Lots expiring within two weeks" },
    schedule: { every: "day" },
    data: {
      scan: "stock_lots",
      where: [["expiry_date", "<=", { today: 14 }]],
      select: ["id", "expiry_date"],
      orderBy: [
        ["expiry_date", "asc"],
        ["id", "asc"],
      ],
      limit: 100,
    },
    when: "rows",
    repeat: "new",
    key: "id",
    columns: [{ field: "id" }, { field: "expiry_date", format: "date" }],
    then: { notify: "inbox" },
    manifest: { reads: ["stock_lots"], acts: [], channels: ["inbox"] },
  };

  it("sends what the loader path sends", async () => {
    const now = new Date(`${DEMO_TODAY}T09:00:00Z`);
    const run = async (extra: { load?: (r: string) => Promise<Row[]>; query?: (ir: IR, o: { today: string }) => Promise<QueryResult> }) => {
      const sent: AutomationMessage[] = [];
      const out = await runAutomation(
        { id: "a1", role: "member", automation, createdAt: "2026-10-01T00:00:00Z" },
        { manifest: m, now, force: true, notify: async (msg) => void sent.push(msg), ...extra },
      );
      return { out, sent };
    };
    const viaLoad = await run({ load: async (r) => rowsOf(stores.t1, r) });
    const viaSql = await run({ query: (ir, { today }) => runSql(ir, { ...dbFor("t1"), manifest: m, today }) });
    expect(viaSql.out.state.lastStatus).toBe("sent");
    expect(viaSql.sent[0].rows.length).toBeGreaterThan(0);
    expect(viaSql.sent).toEqual(viaLoad.sent);
    expect(viaSql.out.state.seen).toEqual(viaLoad.out.state.seen);
  });

  it("refuses to run with neither load nor query", async () => {
    const out = await runAutomation({ id: "a1", role: "member", automation, createdAt: "2026-10-01T00:00:00Z" }, { manifest: m, force: true, notify: async () => {} });
    expect(out.state).toMatchObject({ lastStatus: "error" });
    expect(out.state.lastMessage).toMatch(/load or query/);
  });
});
