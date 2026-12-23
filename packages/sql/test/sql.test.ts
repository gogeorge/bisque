import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { PGlite } from "@electric-sql/pglite";
import type { FieldType } from "@bisquejs/contract";
import { serveDistinct, serveQuery, validateIR, type IR, type QueryResult, type Row } from "@bisquejs/ir";
import { runAutomation, type Automation, type AutomationMessage } from "@bisquejs/spec";
import { sankeyDraft, sankeyRefinedDraft, DEMO_TODAY } from "../../../examples/4caster-fixture/src";
import { compileSql, runSql, serveSqlDistinct, serveSqlQuery, type SqlDatabase } from "../src";
import { cases, drawn, expectSame, irArb, m, memory, reference, rowsOf, sorted, stores, withParams } from "./cases";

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

const sql = (tenant: string, ir: IR, params: Record<string, unknown> = {}) => runSql(ir, { ...dbFor(tenant), manifest: m, params, today: DEMO_TODAY });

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
    await fc.assert(
      fc.asyncProperty(irArb, async ({ tenant, ...raw }) => {
        const ir = drawn({ tenant, ...raw } as never);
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
