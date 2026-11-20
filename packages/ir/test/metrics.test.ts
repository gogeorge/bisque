import { describe, expect, it } from "vitest";
import { defineBisque, metricProblems, toManifest } from "@bisque/contract";
import { contract, DEMO_TODAY, derivedResources, seedStore } from "../../../examples/4caster-fixture/src";
import { compileSql, expandMetrics, memoryExecutor, validateIR, type IR } from "../src";

const m = toManifest(contract);
const ex = memoryExecutor(() => seedStore({ today: DEMO_TODAY }), derivedResources);
const run = (ir: unknown, params?: Record<string, unknown>) => ex.run(ir as IR, { manifest: m, params, today: DEMO_TODAY });

describe("contract metrics", () => {
  it("are published in the manifest and checked", () => {
    expect(Object.keys(m.metrics ?? {})).toEqual(["sales_value", "pieces_sold", "avg_price", "open_campaigns"]);
    const fields = { sales: { fields: m.resources.sales.fields } };
    const bad = metricProblems(
      {
        a: { label: "A", resource: "nope", agg: "sum", field: "x" },
        b: { label: "B", resource: "sales", agg: "sum", field: "month" },
        c: { label: "C", resource: "sales", agg: "sum", field: "*" },
        d: { label: "D", ratio: ["b", "missing"] },
        e: { label: "E", resource: "sales", agg: "count", field: "*", where: [["month", "match" as never, "x"]] },
        f: { label: "F", resource: "sales", agg: "count", field: "*", where: [["month", "=", { param: "month" } as never]] },
      },
      fields,
    ).map((p) => `${p.path}: ${p.message}`);
    expect(bad).toEqual([
      'metrics.a.resource: "nope" is not a resource',
      "metrics.b.field: sum needs a number field; month is string",
      'metrics.c.field: "*" counts rows; it goes with count',
      'metrics.d.ratio.1: "missing" is not a metric',
      "metrics.e.where.0: a filter is [field, op, value]",
      "metrics.f.where.0.2: a metric's filter compares with one plain value",
    ]);
    expect(() => defineBisque({ ...contract, metrics: { x: { label: "X", resource: "sales", agg: "sum", field: "nope" } } })).toThrow(/not a field of sales/);
  });
});

describe("queries that use metrics", () => {
  it("measure exactly what the definition says, under the host's name and format", async () => {
    const ir = {
      scan: "sales",
      where: [["month", "=", "2026-10-01"]],
      measures: [
        { metric: "sales_value", as: "v" },
        { metric: "avg_price", as: "p" },
      ],
      limit: 1,
    };
    const v = validateIR(ir, m, { reads: ["sales"] });
    expect(v.problems).toEqual([]);
    expect(v.columns.v).toMatchObject({ label: "sales value", metric: { name: "sales_value", format: "money" } });
    expect(v.columns.p).toMatchObject({ label: "average price per piece", metric: { name: "avg_price" } });
    expect(v.columns.p_numerator.metric?.part).toBe("numerator");
    const [row] = (await run(ir)).rows;
    const [raw] = (
      await run({
        scan: "sales",
        where: [["month", "=", "2026-10-01"]],
        measures: [
          { sum: "value_ron", as: "v" },
          { sum: "qty_pieces", as: "q" },
        ],
        limit: 1,
      })
    ).rows;
    expect(row.v).toBe(raw.v);
    expect(row.p).toBeCloseTo((raw.v as number) / (raw.q as number), 6);
  });

  it("apply a metric's own filter to its rows only", async () => {
    const statuses = ["planned", "active", "done", "cancelled", "active"];
    const store = {
      ...seedStore({ today: DEMO_TODAY }),
      campaigns: statuses.map((status, i) => ({ id: `c${i}`, name: `C${i}`, type: "discount", date_from: "2026-11-01", date_to: "2026-11-30", status })),
    } as never;
    const local = memoryExecutor(() => store, derivedResources);
    const r = await local.run(
      {
        scan: "campaigns",
        measures: [
          { metric: "open_campaigns", as: "open" },
          { count: "*", as: "all" },
        ],
        limit: 1,
      } as IR,
      { manifest: m },
    );
    expect(r.rows).toEqual([{ open: 3, all: 5 }]);
  });

  it("refuse an unknown metric, or one whose resource the query does not read", () => {
    expect(validateIR({ scan: "sales", measures: [{ metric: "revenue", as: "r" }], limit: 1 }, m).problems[0].message).toMatch(/"revenue" is not a metric \(metrics: sales_value/);
    expect(validateIR({ scan: "stock_lots", measures: [{ metric: "sales_value", as: "r" }], limit: 1 }, m).problems[0].message).toMatch(
      /counts sales, which the query does not read/,
    );
    expect(() =>
      compileSql({ scan: "sales", measures: [{ metric: "revenue", as: "r" }], limit: 1 } as IR, { manifest: m, from: () => ({ strings: ["x"], values: [] }) as never }),
    ).toThrow(/query rejected/);
  });

  it("leave queries without metrics as they are", () => {
    const ir = { scan: "sales", measures: [{ sum: "value_ron", as: "v" }], limit: 1 } as IR;
    expect(expandMetrics(ir, m).ir).toBe(ir);
  });
});

describe("filtered measures", () => {
  it("compare with exact values only, checked like any filter", () => {
    const bad = validateIR(
      {
        scan: "sales",
        join: [{ on: "key_account_id", to: "key_accounts" }],
        measures: [
          { count: "*", as: "a", where: [["key_accounts.name", "match", "Alder Foods"]] },
          { count: "*", as: "b", where: [["qty_pieces", "=", "many"]] },
          { count: "*", as: "c", where: [["nope", "=", 1]] },
        ],
        limit: 1,
      },
      m,
    ).problems.map((p) => p.path);
    expect(bad).toEqual(["measures.0.where.0.1", "measures.1.where.0.2", "measures.2.where.0.0"]);
  });

  it("keep every group, even one with no matching rows", async () => {
    const r = await run({
      scan: "sales",
      join: [{ on: "key_account_id", to: "key_accounts" }],
      groupBy: ["key_accounts.name"],
      measures: [
        { count: "*", as: "lines" },
        { count: "*", as: "huge", where: [["qty_pieces", ">", 1e9]] },
      ],
      limit: 50,
    });
    expect(r.rows.length).toBeGreaterThan(1);
    expect(r.rows.every((x) => (x.lines as number) > 0 && x.huge === 0)).toBe(true);
  });
});
