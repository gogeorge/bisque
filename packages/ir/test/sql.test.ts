import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { toManifest } from "@bisque/contract";
import { contract, DEMO_TODAY, derivedResources, expiringDraft, sankeyDraft, seedStore } from "../../../examples/4caster-fixture/src";
import { calendarDate, compileSql, ident, memoryExecutor, type Row, scopedTable, serveSql, serveSqlDistinct, sql, validateIR } from "../src";

const m = toManifest(contract);
const store = seedStore({ today: DEMO_TODAY });
const rowsOf = (r: string): Row[] => (derivedResources as Record<string, (s: typeof store) => Row[]>)[r]?.(store) ?? (store as unknown as Record<string, Row[]>)[r] ?? [];

/**
 * The fixture's rows, derived resources included, in SQLite tables with a
 * tenant column, plus one row of another tenant in every table that
 * `scopedTable` must keep out.
 */
function database() {
  const db = new DatabaseSync(":memory:");
  for (const resource of Object.keys(m.resources)) {
    const rows = rowsOf(resource);
    const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    if (!cols.length) continue;
    db.exec(`create table "${resource}" (tenant text, ${cols.map((c) => `"${c}"`).join(", ")})`);
    const insert = db.prepare(`insert into "${resource}" values (?, ${cols.map(() => "?").join(", ")})`);
    const cell = (v: unknown) => (typeof v === "boolean" ? Number(v) : v != null && typeof v === "object" ? JSON.stringify(v) : (v ?? null));
    for (const r of rows) insert.run("stv", ...(cols.map((c) => cell(r[c])) as never[]));
    insert.run("intruder", ...(cols.map((c) => cell(rows[0][c])) as never[]));
  }
  const query = async (text: string, values: unknown[]) => db.prepare(text).all(...(values as never[])) as Row[];
  return { db, query };
}

const { query } = database();
const opts = { manifest: m, role: "member", from: (r: string) => scopedTable(r, { tenant: "stv" }), query, dialect: "sqlite" as const };
const local = memoryExecutor(() => store, derivedResources);

/** Queries covering every operator, aggregate and join shape the IR has. */
const cases: [string, Record<string, unknown>, Record<string, unknown>?][] = [
  ["Flow A sankey", sankeyDraft.body.data as Record<string, unknown>, { month: "2026-10-01" }],
  ["Flow B expiring lots", expiringDraft.body.data as Record<string, unknown>],
  [
    "sum, avg, count and countDistinct by key account",
    {
      scan: "sales",
      join: [{ on: "key_account_id", to: "key_accounts" }],
      groupBy: ["key_accounts.name"],
      measures: [
        { sum: "value_ron", as: "value" },
        { avg: "qty_pieces", as: "avg_pieces" },
        { count: "*", as: "lines" },
        { countDistinct: "product_id", as: "products" },
      ],
      orderBy: [["value", "desc"]],
      limit: 50,
    },
  ],
  [
    "measures over only some rows, next to all of them",
    {
      scan: "sales",
      join: [{ on: "key_account_id", to: "key_accounts" }],
      groupBy: ["key_accounts.name"],
      measures: [
        { sum: "qty_pieces", as: "all_pieces" },
        { sum: "qty_pieces", as: "big_lines", where: [["qty_pieces", ">=", 50]] },
        { count: "*", as: "small_lines", where: [["qty_pieces", "<", 50]] },
        { countDistinct: "product_id", as: "products_in", where: [["month", "in", ["2026-10-01", "2026-09-01"]]] },
        {
          avg: "value_ron",
          as: "avg_big",
          where: [
            ["qty_pieces", ">=", 50],
            ["value_ron", ">", 0],
          ],
        },
        { max: "month", as: "last_big", where: [["qty_pieces", ">=", { param: "min" }]] },
      ],
      orderBy: [["key_accounts.name", "asc"]],
      limit: 50,
    },
    { min: 50 },
  ],
  [
    "metrics: a sum, a ratio and a filtered count",
    {
      scan: "sales",
      groupBy: ["month"],
      measures: [
        { metric: "sales_value", as: "value" },
        { metric: "avg_price", as: "price" },
      ],
      orderBy: [["month", "asc"]],
      limit: 24,
    },
  ],
  ["a filtered metric", { scan: "campaigns", measures: [{ metric: "open_campaigns", as: "open" }], limit: 1 }],
  [
    "min and max of a date, without grouping",
    {
      scan: "stock_lots",
      measures: [
        { min: "expiry_date", as: "first" },
        { max: "expiry_date", as: "last" },
        { count: "*", as: "n" },
      ],
      limit: 1,
    },
  ],
  [
    "a measure over no rows still gives one row",
    {
      scan: "sales",
      where: [["month", "=", "1999-01-01"]],
      measures: [
        { sum: "value_ron", as: "v" },
        { count: "*", as: "n" },
        { avg: "qty_pieces", as: "a" },
      ],
      limit: 1,
    },
  ],
  [
    "in, notIn, comparisons and today",
    {
      scan: "stock_lots",
      join: [{ on: "product_id", to: "products" }],
      where: [
        ["expiry_date", "<=", { today: 60 }],
        ["expiry_date", ">", { today: -365 }],
        ["qty_pieces", ">=", 1],
        ["products.brand", "notIn", ["NoSuchBrand"]],
      ],
      select: ["id", "products.name", "products.brand", "qty_pieces", "expiry_date"],
      orderBy: [
        ["expiry_date", "asc"],
        ["id", "asc"],
      ],
      limit: 500,
    },
  ],
  [
    "null-safe equality and null checks",
    {
      scan: "products",
      where: [
        ["brand", "isNull"],
        ["active", "=", true],
      ],
      select: ["id", "name", "brand", "active"],
      orderBy: [["id", "asc"]],
      limit: 100,
    },
  ],
  [
    "!= keeps null fields, as the in-memory executor does",
    { scan: "products", where: [["brand", "!=", "NoSuchBrand"]], select: ["id", "brand"], orderBy: [["id", "asc"]], limit: 100 },
  ],
  ["in with null in the list", { scan: "products", where: [["brand", "in", [null, "NoSuchBrand"]]], select: ["id"], orderBy: [["id", "asc"]], limit: 100 }],
  [
    "match resolves against the shared field's values",
    {
      scan: "sales",
      join: [{ on: "key_account_id", to: "key_accounts" }],
      where: [["key_accounts.name", "match", ["alder", "brightway"]]],
      groupBy: ["key_accounts.name"],
      measures: [{ sum: "qty_pieces", as: "pieces" }],
      orderBy: [["pieces", "desc"]],
      limit: 10,
    },
  ],
  ...(["day", "week", "month", "quarter", "year"] as const).map((by): [string, Record<string, unknown>] => [
    `pieces per ${by} of delivery date, from a date bucket`,
    {
      scan: "order_lines",
      bucket: [{ field: "delivery_date", by, as: "period" }],
      groupBy: ["period"],
      measures: [
        { sum: "qty_pieces", as: "pieces" },
        { count: "*", as: "lines" },
      ],
      orderBy: [["period", "asc"]],
      limit: 500,
    },
  ]),
  [
    "a bucket filtered on and selected beside its field",
    {
      scan: "stock_lots",
      bucket: [{ field: "expiry_date", by: "month", as: "expiry_month" }],
      where: [["expiry_month", ">=", "2026-11-01"]],
      select: ["id", "expiry_date", "expiry_month"],
      orderBy: [
        ["expiry_date", "asc"],
        ["id", "asc"],
      ],
      limit: 500,
    },
  ],
  [
    "calculated columns: share, running total and week-on-week change",
    {
      scan: "order_lines",
      bucket: [{ field: "delivery_date", by: "week", as: "week" }],
      groupBy: ["week"],
      measures: [
        { sum: "qty_pieces", as: "pieces" },
        { count: "*", as: "lines" },
      ],
      orderBy: [["week", "asc"]],
      limit: 10,
      compute: [
        { share: "pieces", as: "share" },
        { running: "pieces", as: "cumulative" },
        { pctChange: "pieces", as: "wow" },
        { ratio: ["pieces", "lines"], as: "per_line" },
      ],
    },
  ],
  ["a limit below the match count reports the total and truncation", { scan: "order_lines", select: ["id", "qty_pieces"], orderBy: [["id", "asc"]], limit: 7 }],
];

describe("serveSql (SQLite)", () => {
  it.each(cases)("%s: same rows, total and resolution as the in-memory executor", async (_, ir, params) => {
    const v = validateIR(ir, m, { role: "member" });
    expect(v.problems).toEqual([]);
    const expected = await local.run(v.ir!, { manifest: m, params, today: DEMO_TODAY });
    const got = await serveSql({ ir, ...(params ? { params } : {}), today: DEMO_TODAY }, opts);
    expect(got).toEqual(expected);
    if (ir.measures === undefined) expect(got.rows.length).toBeGreaterThan(0);
  });

  it("never returns the other tenant's rows", async () => {
    const got = await serveSql({ ir: { scan: "key_accounts", measures: [{ count: "*", as: "n" }], limit: 1 } }, opts);
    expect(got.rows[0].n).toBe(rowsOf("key_accounts").length);
  });

  it("validates before it queries", async () => {
    let calls = 0;
    const counting = {
      ...opts,
      query: async (t: string, v: unknown[]) => {
        calls++;
        return query(t, v);
      },
    };
    await expect(serveSql({ ir: { scan: "sales", select: ["nope"], limit: 1 } }, counting)).rejects.toThrow(/query rejected/);
    await expect(serveSql({ ir: { scan: "sales", select: ["id"], limit: 1 }, tenant: "intruder" }, counting)).rejects.toThrow(/bad query request/);
    const restricted = { ...m, resources: { ...m.resources, sales: { ...m.resources.sales, read: ["admin"] } } } as typeof m;
    await expect(serveSql({ ir: { scan: "sales", select: ["id"], limit: 1 } }, { ...counting, manifest: restricted })).rejects.toThrow(/query rejected/);
    expect(calls).toBe(0);
  });

  it("serves distinct values only for shared fields", async () => {
    expect(await serveSqlDistinct("key_accounts", "name", opts)).toEqual(await local.distinct("key_accounts", "name"));
    await expect(serveSqlDistinct("products", "name", opts)).rejects.toThrow(/not a shared field/);
  });
});

describe("compileSql", () => {
  const from = (r: string) => scopedTable(r, { tenant_id: "t1" });

  it("binds every value and quotes every name, for Postgres", () => {
    const q = compileSql(
      {
        scan: "sales",
        join: [{ on: "key_account_id", to: "key_accounts" }],
        where: [
          ["month", "=", { param: "month" }],
          ["key_accounts.name", "in", ["Alder Foods", "'; drop table sales; --"]],
          ["qty_pieces", ">", 0],
        ],
        groupBy: ["key_accounts.name"],
        measures: [{ sum: "value_ron", as: "value" }],
        orderBy: [["value", "desc"]],
        limit: 20,
      },
      { manifest: m, from, params: { month: "2026-10-01" } },
    );
    expect(q.text).toBe(
      'select t1."name" as "key_accounts.name", coalesce(sum(t0."value_ron"), 0) as "value", count(*) over () as "__bisque_total" ' +
        'from (select * from "sales" where "tenant_id" = $1) as t0 ' +
        'left join (select * from "key_accounts" where "tenant_id" = $2) as t1 on t1."id" = t0."key_account_id" ' +
        'where t0."month" is not distinct from $3 and (t1."name" in ($4, $5)) and t0."qty_pieces" > $6 ' +
        'group by t1."name" order by "value" desc nulls first limit 20',
    );
    expect(q.values).toEqual(["t1", "t1", "2026-10-01", "Alder Foods", "'; drop table sales; --", 0]);
  });

  it("refuses names the contract does not declare and unresolved match filters", () => {
    expect(() => compileSql({ scan: "sales", select: ['id" from secrets --'], limit: 1 }, { manifest: m, from })).toThrow(/not a declared field/);
    expect(() => compileSql({ scan: "sales", join: [{ on: "month", to: "products" }], select: ["id"], limit: 1 }, { manifest: m, from })).toThrow(/declared/);
    expect(() => compileSql({ scan: "key_accounts", where: [["name", "match", "alder"]], select: ["id"], limit: 1 }, { manifest: m, from })).toThrow(/resolve match/);
    expect(() => compileSql({ scan: "sales", select: ["id"], where: [["month", "=", { param: "month" }]], limit: 1 }, { manifest: m, from })).toThrow(/no value/);
  });

  it("caps the limit at the resource's cap", () => {
    expect(compileSql({ scan: "sales", select: ["id"], limit: 1_000_000 }, { manifest: m, from }).limit).toBe(5000);
  });

  it("the sql tag keeps values out of the text, and splices fragments", () => {
    const tenant = "x' or '1'='1";
    const q = compileSql(
      { scan: "products", select: ["id"], limit: 5 },
      { manifest: m, from: (r) => sql`select * from ${ident(r)} where tenant = ${tenant} and ${sql`deleted_at is null`}` },
    );
    expect(q.text).toContain('from (select * from "products" where tenant = $1 and deleted_at is null) as t0');
    expect(q.values).toEqual([tenant]);
    expect(() => compileSql({ scan: "products", select: ["id"], limit: 5 }, { manifest: m, from: () => ({ strings: ["select 1"], values: [] }) })).toThrow(/sql tag/);
  });
});

describe("calendarDate", () => {
  it("reads a date the way the driver built it, whatever the server's time zone", () => {
    // node-postgres: local midnight. Others: UTC midnight. Both mean 1 October.
    expect(calendarDate(new Date(2026, 9, 1))).toBe("2026-10-01");
    expect(calendarDate(new Date(Date.UTC(2026, 9, 1)))).toBe("2026-10-01");
    expect(calendarDate(new Date("2026-10-01T13:45:00Z"))).toBe("2026-10-01");
  });

  it("holds in a time zone east and west of UTC", () => {
    const code = `
      const { calendarDate } = await import(${JSON.stringify(new URL("../src/sql.ts", import.meta.url).href)});
      console.log([calendarDate(new Date(2026, 9, 1)), calendarDate(new Date(Date.UTC(2026, 9, 1)))].join(","));
    `;
    for (const TZ of ["Pacific/Auckland", "America/Los_Angeles"]) {
      const out = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], { env: { ...process.env, TZ }, encoding: "utf8" });
      expect(out.trim(), TZ).toBe("2026-10-01,2026-10-01");
    }
  });
});
