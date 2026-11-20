import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { PGlite } from "@electric-sql/pglite";
import { type FieldType, toManifest } from "@bisque/contract";
import { contract, DEMO_TODAY, derivedResources, expiringDraft, sankeyDraft, sankeyRefinedDraft, seedStore, type Store } from "../../../examples/4caster-fixture/src";
import { type IR, memoryExecutor, type QueryResult, type Row, scopedTable, serveSql, serveSqlDistinct, validateIR } from "../src";

/**
 * serveSql on a real PostgreSQL (PGlite), not only the SQL text: every result
 * must equal the in-memory executor's over the same rows. Two tenants share
 * the same tables and the same ids, so an unscoped read or join would show.
 */
const m = toManifest(contract);
const stores: Record<string, Store> = { t1: seedStore({ today: DEMO_TODAY }), t2: seedStore({ today: DEMO_TODAY, seed: 7 }) };
const rowsOf = (store: Store, r: string): Row[] => (derivedResources as Record<string, (s: Store) => Row[]>)[r]?.(store) ?? (store as unknown as Record<string, Row[]>)[r] ?? [];

const PG_TYPE: Record<FieldType, string> = {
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
const optsFor = (tenant: string) => ({ manifest: m, role: "member", from: (r: string) => scopedTable(r, { tenant_id: tenant }), query, dialect: "postgres" as const });

beforeAll(async () => {
  db = new PGlite();
  for (const [name, res] of Object.entries(m.resources)) {
    // Money as numeric, which Postgres drivers return as text, to prove the result is normalised.
    const cols = Object.entries(res.fields).map(([f, d]) => `"${f}" ${f === "value_ron" ? "numeric(14,2)" : PG_TYPE[d.type]}`);
    await db.exec(`create table "${name}" ("tenant_id" text not null, ${cols.join(", ")})`);
    const fields = Object.keys(res.fields);
    for (const [tenant, store] of Object.entries(stores)) {
      const rows = rowsOf(store, name);
      for (let i = 0; i < rows.length; i += 400) {
        const values: unknown[] = [];
        const tuples = rows.slice(i, i + 400).map((r) => {
          const cells = [tenant, ...fields.map((f) => (r[f] != null && typeof r[f] === "object" ? JSON.stringify(r[f]) : (r[f] ?? null)))];
          return `(${cells.map((v) => `$${values.push(v)}`).join(", ")})`;
        });
        if (tuples.length) await db.query(`insert into "${name}" ("tenant_id", ${fields.map((f) => `"${f}"`).join(", ")}) values ${tuples.join(", ")}`, values);
      }
    }
  }
});
afterAll(() => db?.close());

const memory = (tenant: string, ir: IR, params: Record<string, unknown> = {}) =>
  memoryExecutor(() => stores[tenant], derivedResources).run(ir, { manifest: m, params, today: DEMO_TODAY });
const postgres = (tenant: string, ir: IR, params: Record<string, unknown> = {}) => serveSql({ ir, params, today: DEMO_TODAY }, optsFor(tenant));

const sorted = (rows: Row[]) => rows.map((r) => JSON.stringify(Object.entries(r))).sort();

/** Same rows (as a multiset, since ties may come back in another order), totals, truncation and name resolution. */
function expectSame(got: QueryResult, want: QueryResult, ir: IR) {
  expect(got.total).toBe(want.total);
  expect(got.truncated).toBe(want.truncated);
  expect(got.resolution).toEqual(want.resolution);
  expect(got.rows.length).toBe(want.rows.length);
  if (!want.truncated) expect(sorted(got.rows)).toEqual(sorted(want.rows));
  const first = ir.orderBy?.[0];
  if (first) {
    const [col, dir] = first;
    const nums = got.rows.map((r) => r[col]).filter((v): v is number => typeof v === "number");
    expect(nums).toEqual([...nums].sort((a, b) => (dir === "asc" ? a - b : b - a)));
  }
}

const reference: [string, IR, Record<string, unknown>][] = [
  ["Flow A sankey", sankeyDraft.body.data as unknown as IR, { month: "2026-09-01" }],
  ["Flow A refined, with match", sankeyRefinedDraft.body.data as unknown as IR, { month: "2026-10-01" }],
  ["Flow B expiring lots, with {today}", expiringDraft.body.data as unknown as IR, {}],
];

const cases: [string, IR][] = [
  ["nullable != keeps nulls", { scan: "products", where: [["brand", "!=", "Nordic"]], select: ["id", "brand"], orderBy: [["id", "asc"]], limit: 100 }],
  ["isNull and notNull", { scan: "products", where: [["brand", "notNull"]], select: ["id"], limit: 100 }],
  ["notIn keeps nulls", { scan: "products", where: [["brand", "notIn", ["Nordic"]]], select: ["id", "brand"], limit: 100 }],
  [
    "in on a joined field",
    { scan: "order_lines", join: [{ on: "key_account_id", to: "key_accounts" }], where: [["key_accounts.code", "in", ["ALDER", "CORVO"]]], select: ["id"], limit: 5000 },
  ],
  ["dates against {today}, and as output", { scan: "order_lines", where: [["delivery_date", ">=", { today: -30 }]], select: ["id", "delivery_date", "qty_pieces"], limit: 5000 }],
  ["truncated, with the total", { scan: "order_lines", select: ["id", "qty_pieces"], orderBy: [["qty_pieces", "desc"]], limit: 7 }],
  [
    "aggregates over nothing",
    {
      scan: "sales",
      where: [["month", "=", "1999-01-01"]],
      measures: [
        { sum: "value_ron", as: "s" },
        { avg: "value_ron", as: "a" },
        { count: "*", as: "n" },
      ],
      limit: 1,
    },
  ],
  [
    "group by a date, with min and max of a date",
    {
      scan: "order_lines",
      groupBy: ["month"],
      measures: [
        { count: "*", as: "n" },
        { countDistinct: "product_id", as: "products" },
        { min: "delivery_date", as: "first" },
        { max: "delivery_date", as: "last" },
      ],
      orderBy: [["n", "desc"]],
      limit: 50,
    },
  ],
  [
    "booleans on a joined resource, numeric money summed",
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
];

describe("serveSql on PostgreSQL matches the in-memory executor", () => {
  for (const [name, ir, params] of reference) {
    it(name, async () => {
      expect(validateIR(ir, m).problems).toEqual([]);
      const want = await memory("t1", ir, params);
      expect(want.rows.length).toBeGreaterThan(0);
      expectSame(await postgres("t1", ir, params), want, ir);
    });
  }
  for (const [name, ir] of cases) {
    it(name, async () => {
      expect(validateIR(ir, m).problems).toEqual([]);
      expectSame(await postgres("t1", ir), await memory("t1", ir), ir);
    });
  }

  it("returns numbers for numeric columns and counts, and YYYY-MM-DD for date columns", async () => {
    const res = await postgres("t1", expiringDraft.body.data as unknown as IR);
    const row = res.rows[0];
    expect(Object.values(row).some((v) => typeof v === "number")).toBe(true);
    expect(Object.values(row).some((v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v))).toBe(true);
    const money = await postgres("t1", sankeyDraft.body.data as unknown as IR, { month: "2026-09-01" });
    expect(typeof money.rows[0].value).toBe("number");
  });

  it("matches on random grouped queries (property)", async () => {
    const condArb = fc.oneof(
      fc.constant(["month", "=", "2026-09-01"]),
      fc.constant(["month", "in", ["2026-08-01", "2026-10-01"]]),
      fc.constant(["qty_pieces", ">", 100]),
      fc.constant(["qty_pieces", "<=", 48]),
      fc.constant(["products.brand", "isNull"]),
      fc.constant(["products.brand", "!=", "Nordic"]),
      fc.constant(["products.active", "=", true]),
      fc.constant(["key_accounts.name", "match", ["alder", "bright"]]),
      fc.constant(["key_accounts.code", "notIn", ["DUNM"]]),
    );
    const irArb = fc.record({
      scan: fc.constantFrom("sales", "order_lines"),
      where: fc.array(condArb, { maxLength: 3 }),
      groupBy: fc.subarray(["month", "key_accounts.name", "products.name", "products.brand", "products.active"], { maxLength: 3 }),
      measures: fc.subarray(
        [
          { sum: "qty_pieces", as: "pieces" },
          { count: "*", as: "n" },
          { countDistinct: "products.id", as: "products_n" },
          { max: "qty_pieces", as: "biggest" },
          { avg: "qty_pieces", as: "mean" },
        ],
        { minLength: 1 },
      ),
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
        expectSame(await postgres(tenant, ir), await memory(tenant, ir), ir);
      }),
      { numRuns: 60 },
    );
  });
});

describe("tenants on PostgreSQL", () => {
  it("scopes every touched resource, joins included", async () => {
    const ir = sankeyDraft.body.data as unknown as IR;
    const params = { month: "2026-09-01" };
    for (const t of ["t1", "t2"]) expectSame(await postgres(t, ir, params), await memory(t, ir, params), ir);
    expect(sorted((await postgres("t1", ir, params)).rows)).not.toEqual(sorted((await postgres("t2", ir, params)).rows));
  });

  it("serves a shared field's values for the tenant only, sorted as serveDistinct sorts them", async () => {
    const want = [...new Set(stores.t1.key_accounts.map((k) => k.name))].sort((a, b) => a.localeCompare(b));
    expect(await serveSqlDistinct("key_accounts", "name", optsFor("t1"))).toEqual(want);
  });
});
