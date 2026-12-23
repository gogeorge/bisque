import fc from "fast-check";
import { expect } from "vitest";
import { toManifest } from "@bisquejs/contract";
import { memoryExecutor, type IR, type QueryResult, type Row } from "@bisquejs/ir";
import { contract, derivedResources, expiringDraft, sankeyDraft, sankeyRefinedDraft, seedStore, DEMO_TODAY, type Store } from "../../../examples/4caster-fixture/src";

/** What every engine is checked against: the same queries over the same rows as the in-memory executor. */
export const m = toManifest(contract);
/** Two tenants in the same tables with the same ids, so an unscoped read or join would show. */
export const stores: Record<string, Store> = { t1: seedStore({ today: DEMO_TODAY }), t2: seedStore({ today: DEMO_TODAY, seed: 7 }) };
export const rowsOf = (store: Store, r: string): Row[] =>
  (derivedResources as Record<string, (s: Store) => Row[]>)[r]?.(store) ?? (store as unknown as Record<string, Row[]>)[r] ?? [];
export const memory = (tenant: string, ir: IR, params: Record<string, unknown> = {}) =>
  memoryExecutor(() => stores[tenant], derivedResources).run(ir, { manifest: m, params, today: DEMO_TODAY });

const key = (r: Row) => JSON.stringify(Object.entries(r));
export const sorted = (rows: Row[]) => rows.map(key).sort();

/**
 * The SQL result is the in-memory one: same rows (as a multiset, since ties
 * may come back in another order), same total, same truncation, same match
 * resolution, and rows ordered by the query's numeric keys.
 */
export function expectSame(got: QueryResult, want: QueryResult, ir: IR) {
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

export const reference: [string, IR, Record<string, unknown>][] = [
  ["Listing 3 (sankey)", sankeyDraft.body.data as unknown as IR, { month: "2026-09-01" }],
  ["Flow A refined (match)", sankeyRefinedDraft.body.data as unknown as IR, { month: "2026-10-01" }],
  ["Flow B (expiring lots, {today})", expiringDraft.body.data as unknown as IR, {}],
];

export const cases: [string, IR][] = [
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

export const withParams: [string, IR, Record<string, unknown>][] = [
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
export const irArb = fc.record({
  scan: fc.constantFrom(...scans),
  where: fc.array(condArb, { maxLength: 3 }),
  groupBy: groupArb,
  measures: measureArb,
  limit: fc.integer({ min: 1, max: 400 }),
  tenant: fc.constantFrom("t1", "t2"),
});
/** A drawn query, with the joins its fields need and an order that a tie cannot upset. */
export const drawn = ({ tenant: _, ...raw }: { tenant: string; measures: { as: string }[] }) =>
  ({
    ...raw,
    join: [
      { on: "product_id", to: "products" },
      { on: "key_account_id", to: "key_accounts" },
    ],
    orderBy: [[raw.measures[0].as, "desc"]],
  }) as unknown as IR;
