import { createRequire } from "node:module";
import fc from "fast-check";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineBisque, ref, toManifest, z, type ContractManifest, type FieldType } from "@bisquejs/contract";
import { runIR, validateIR, type IR, type Row } from "@bisquejs/ir";
import { DEMO_TODAY } from "../../../examples/4caster-fixture/src";
import { compileSql, runSql, serveSqlDistinct, type SqlDatabase, type SqlDialect } from "../src";
import { cases, drawn, expectSame, irArb, m, memory, reference, rowsOf, stores, withParams } from "./cases";

/**
 * The other databases against the in-memory executor, on real engines:
 * SQLite through node:sqlite, and MySQL when BISQUE_TEST_MYSQL_URL names a
 * server the tests may create and drop databases on (CI sets it).
 */
type Engine = { query: (text: string, values: unknown[]) => Promise<Row[]>; close: () => Promise<void> };
type Setup = { dialect: SqlDialect; open: () => Promise<Engine>; type: Record<FieldType, string>; q: (n: string) => string };

const json = { array: "JSON", object: "JSON", unknown: "JSON" };
const sqlite: Setup = {
  dialect: "sqlite",
  q: (n) => `"${n}"`,
  // NOCASE on purpose: comparisons must stay exact whatever the column says.
  type: { string: "TEXT COLLATE NOCASE", enum: "TEXT COLLATE NOCASE", number: "REAL", boolean: "INTEGER", date: "TEXT", datetime: "TEXT", ...json },
  async open() {
    // Required at run time: bundlers do not know node:sqlite.
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
    const db = new DatabaseSync(":memory:");
    return {
      query: async (text, values) => db.prepare(text).all(...values.map((v) => (typeof v === "boolean" ? Number(v) : v))) as Row[],
      close: async () => db.close(),
    };
  },
};

const mysqlUrl = process.env.BISQUE_TEST_MYSQL_URL;
const mysql: Setup = {
  dialect: "mysql",
  q: (n) => `\`${n}\``,
  // The server's usual collation, which ignores case and accents.
  type: { string: "VARCHAR(191)", enum: "VARCHAR(191)", number: "DOUBLE", boolean: "BOOLEAN", date: "DATE", datetime: "DATETIME(3)", ...json },
  async open() {
    const { createPool, createConnection } = await import("mysql2/promise");
    const name = `bisque_test_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
    const admin = await createConnection(mysqlUrl!);
    await admin.query(`CREATE DATABASE ${name} CHARACTER SET utf8mb4`);
    const url = new URL(mysqlUrl!);
    url.pathname = `/${name}`;
    const pool = createPool(url.toString());
    return {
      query: async (text, values) => (await pool.query(text, values))[0] as Row[],
      close: async () => {
        await pool.end();
        await admin.query(`DROP DATABASE ${name}`);
        await admin.end();
      },
    };
  },
};
const postgres: Setup = {
  dialect: "postgres",
  q: (n) => `"${n}"`,
  type: { string: "text", enum: "text", number: "double precision", boolean: "boolean", date: "date", datetime: "timestamptz", array: "jsonb", object: "jsonb", unknown: "jsonb" },
  async open() {
    const db = new PGlite();
    return { query: async (text, values) => (await db.query<Row>(text, values)).rows, close: () => db.close() };
  },
};

async function load(e: Engine, s: Setup, manifest: ContractManifest, rows: (tenant: string, resource: string) => Row[], tenants: string[]) {
  for (const [name, res] of Object.entries(manifest.resources)) {
    const fields = Object.keys(res.fields);
    await e.query(`CREATE TABLE ${s.q(name)} (${s.q("tenant_id")} ${s.type.string} NOT NULL, ${fields.map((f) => `${s.q(f)} ${s.type[res.fields[f].type]}`).join(", ")})`, []);
    for (const tenant of tenants) {
      const all = rows(tenant, name);
      for (let i = 0; i < all.length; i += 200) {
        const values: unknown[] = [];
        const mark = (v: unknown) => {
          values.push(typeof v === "string" && s.dialect === "mysql" ? v.replace(/^(\d{4}-\d{2}-\d{2})T(.*)Z$/, "$1 $2") : (v ?? null));
          return s.dialect === "postgres" ? `$${values.length}` : "?";
        };
        const tuples = all.slice(i, i + 200).map((r) => `(${[tenant, ...fields.map((f) => r[f])].map(mark).join(", ")})`);
        await e.query(`INSERT INTO ${s.q(name)} (${["tenant_id", ...fields].map(s.q).join(", ")}) VALUES ${tuples.join(", ")}`, values);
      }
    }
  }
}

for (const s of [sqlite, mysql]) {
  describe.runIf(s !== mysql || mysqlUrl)(`${s.dialect} matches the in-memory executor`, () => {
    let e: Engine;
    const dbFor = (tenant: string): SqlDatabase => ({ query: (t, v) => e.query(t, v), dialect: s.dialect, scope: () => ({ tenant_id: tenant }) });
    const sql = (tenant: string, ir: IR, params: Record<string, unknown> = {}) => runSql(ir, { ...dbFor(tenant), manifest: m, params, today: DEMO_TODAY });
    beforeAll(async () => {
      e = await s.open();
      await load(e, s, m, (t, r) => rowsOf(stores[t], r), ["t1", "t2"]);
    }, 60_000);
    afterAll(() => e?.close());

    for (const [name, ir, params = {}] of [...reference, ...cases, ...withParams] as [string, IR, Record<string, unknown>?][])
      it(name, async () => expectSame(await sql("t1", ir, params), await memory("t1", ir, params), ir));

    it("matches on random queries (property)", async () => {
      await fc.assert(
        fc.asyncProperty(irArb, async (raw) => {
          const ir = drawn(raw as never);
          expect(validateIR(ir, m).problems).toEqual([]);
          expectSame(await sql(raw.tenant, ir), await memory(raw.tenant, ir), ir);
        }),
        { numRuns: 60 },
      );
    }, 60_000);

    it("serves shared values", async () => {
      const got = await serveSqlDistinct("key_accounts", "name", { ...dbFor("t1"), manifest: m, role: "member" });
      expect(got).toEqual([...new Set(rowsOf(stores.t1, "key_accounts").map((r) => String(r.name)))].sort((a, b) => a.localeCompare(b)));
    });
  });
}

// ── What each database does differently on its own ─────────────────────────

const hr = toManifest(
  defineBisque({
    app: "hr",
    resources: {
      people: {
        fields: { id: z.string(), name: z.string(), team: z.string().nullable(), salary: z.number().nullable(), active: z.boolean(), seen_at: z.string().datetime() },
        disclose: { salary: "aggregate" },
        discloseOver: { min: 3 },
      },
      slips: {
        fields: { id: z.string(), person_id: ref("people"), paid_on: z.string().date(), net: z.number() },
        disclose: { net: "aggregate" },
        discloseOver: { min: 2, per: "person_id" },
      },
    },
  }),
);
const person = (id: string, name: string, team: string | null, salary: number | null, day: number) => ({
  id,
  name,
  team,
  salary,
  active: day % 2 === 0,
  seen_at: `2026-03-0${day}T09:30:00.000Z`,
});
const people = [
  person("p1", "Ana", "Ops", 10, 1),
  person("P1", "ANA", "ops", 20, 2),
  person("p2", "Zoë", "Ops", 30, 3),
  person("p3", "Zoe", "Ops", 50, 4),
  person("p4", 'O\'Neil \\ "x"', null, 70, 5),
  person("p5", "Bo ", "Ops ", null, 6),
];
const slips = [
  ...["01", "02", "03", "04"].map((x, i) => ({ id: `a${x}`, person_id: "p1", paid_on: `2026-${x}-15`, net: i + 1 })),
  { id: "b1", person_id: "P1", paid_on: "2026-01-20", net: 100 },
  { id: "b2", person_id: "p2", paid_on: "2025-12-31", net: 1000 },
];

for (const s of [postgres, sqlite, mysql]) {
  describe.runIf(s !== mysql || mysqlUrl)(`${s.dialect}: exact text, aggregate-only fields and scoping`, () => {
    let e: Engine;
    const query = (t: string, v: unknown[]) => e.query(t, v);
    const run = (ir: IR, tenant: unknown = "acme") => runSql(ir, { query, dialect: s.dialect, scope: () => ({ tenant_id: tenant }), manifest: hr });
    const same = async (ir: IR) => {
      expect(validateIR(ir, hr).problems).toEqual([]);
      const want = runIR(ir, (r) => (r === "people" ? people : slips), { manifest: hr });
      const got = await run(ir);
      const flat = (rows: Row[]) => rows.map((r) => JSON.stringify(r)).sort();
      expect(flat(got.rows)).toEqual(flat(want.rows));
      return got.rows;
    };
    beforeAll(async () => {
      e = await s.open();
      await load(e, s, hr, (t, r) => (r === "people" ? (t === "acme" ? people : [person("x", "Leak", "Ops", 1, 1)]) : t === "acme" ? slips : []), [
        "acme",
        "ACME",
        "acme ",
        "12abc",
      ]);
    }, 60_000);
    afterAll(() => e?.close());

    it("tells names apart that differ only in case, accent or a trailing space", async () => {
      expect(await same({ scan: "people", groupBy: ["team"], measures: [{ count: "*", as: "n" }], limit: 20 })).toHaveLength(4);
      expect(await same({ scan: "people", where: [["name", "=", "Zoe"]], select: ["id"], limit: 20 })).toEqual([{ id: "p3" }]);
      expect(await same({ scan: "people", where: [["name", "in", ["ana", "Ana"]]], select: ["id"], limit: 20 })).toEqual([{ id: "p1" }]);
      await same({ scan: "people", where: [["team", "!=", "ops"]], select: ["id"], limit: 20 });
      expect(await same({ scan: "people", measures: [{ countDistinct: "name", as: "n" }], limit: 1 })).toEqual([{ n: 6 }]);
      expect(await same({ scan: "people", groupBy: ["team"], measures: [{ count: "*", as: "n" }], having: [["team", "=", "Ops"]], limit: 9 })).toEqual([{ team: "Ops", n: 3 }]);
    });

    it("joins on exact keys, so no row is counted twice", async () => {
      expect(
        await same({ scan: "slips", join: [{ on: "person_id", to: "people" }], groupBy: ["people.name"], measures: [{ count: "*", as: "n" }], orderBy: [["n", "desc"]], limit: 9 }),
      ).toHaveLength(3);
    });

    it("returns booleans, date-times and quoted text as they are", async () => {
      const rows = await same({
        scan: "people",
        where: [
          ["active", "=", false],
          ["seen_at", ">=", "2026-03-03T09:30:00.000Z"],
        ],
        select: ["id", "name", "active", "seen_at"],
        orderBy: [["id", "asc"]],
        limit: 20,
      });
      expect(rows[1]).toEqual({ id: "p4", name: 'O\'Neil \\ "x"', active: false, seen_at: "2026-03-05T09:30:00.000Z" });
    });

    it("keeps aggregate-only results over too few records empty", async () => {
      const rows = await same({
        scan: "people",
        groupBy: ["team"],
        measures: [
          { sum: "salary", as: "total" },
          { avg: "salary", as: "mean" },
          { count: "salary", as: "paid" },
          { sum: "salary", as: "active", where: [["active", "=", true]] },
        ],
        orderBy: [["total", "desc"]],
        limit: 20,
      });
      expect(rows.filter((r) => r.total !== null)).toEqual([{ team: "Ops", total: 90, mean: 30, paid: 3, active: null }]);
    });

    it("counts people rather than rows, joined or not", async () => {
      expect(await same({ scan: "slips", where: [["person_id", "=", "p1"]], measures: [{ sum: "net", as: "s" }], limit: 1 })).toEqual([{ s: null }]);
      await same({ scan: "slips", groupBy: ["paid_on"], bucket: { paid_on: "month" }, measures: [{ sum: "net", as: "s" }], having: [["s", ">", 0]], limit: 20 });
      expect(await same({ scan: "slips", join: [{ on: "person_id", to: "people" }], measures: [{ avg: "people.salary", as: "a" }], limit: 1 })).toEqual([{ a: 15 }]);
    });

    it("refuses single values of an aggregate-only field even when nothing validated the query", () => {
      const opts = { manifest: hr, scope: () => ({ tenant_id: "acme" }), dialect: s.dialect };
      expect(() => compileSql({ scan: "people", select: ["name", "salary"], limit: 5 }, opts)).toThrow(/rejected/);
      expect(() => compileSql({ scan: "people", where: [["salary", ">", 1]], select: ["name"], limit: 5 }, opts)).toThrow(/rejected/);
    });

    it("never reads a tenant whose id merely looks alike", async () => {
      const ir: IR = { scan: "people", select: ["name"], limit: 50 };
      expect((await run(ir, "acme")).rows).toHaveLength(people.length);
      expect((await run(ir, "Acme")).rows).toEqual([]);
      if (s !== postgres) expect((await run(ir, 12)).rows).toEqual([]);
      await expect(runSql(ir, { query, dialect: s.dialect, scope: () => ({}), manifest: hr })).rejects.toThrow(/no tenant filter/);
    });
  });
}

it("binds every value and uses each database's own quoting", () => {
  const ir: IR = { scan: "people", where: [["name", "=", "x'; DROP TABLE people; --"]], select: ["id"], limit: 5 };
  for (const dialect of ["mysql", "sqlite"] as const) {
    const q = compileSql(ir, { manifest: hr, scope: () => ({ tenant_id: "acme" }), dialect });
    expect(q.text).not.toMatch(/DROP|acme/);
    expect((q.text.match(/\?/g) ?? []).length).toBe(q.values.length);
  }
  expect(() => compileSql(ir, { manifest: hr, scope: "database", dialect: "oracle" as never })).toThrow(/unknown SQL dialect/);
});
