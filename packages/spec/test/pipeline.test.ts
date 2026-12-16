import { describe, expect, it } from "vitest";
import type { Column, Row } from "@bisquejs/ir";
import { checkPipeline, compareValues, runPipeline, shiftDate, type Derive, type Step } from "../src";

const months = ["2025-01-01", "2025-02-01", "2025-03-01", "2026-01-01", "2026-02-01", "2026-03-01"];
const sales: Row[] = months.flatMap((month, i) => [
  { month, region: "north", amount: 100 + i * 10 },
  { month, region: "south", amount: 50 + i * 5 },
]);
const columns: Record<string, Column> = {
  month: { type: "date", nullable: false, bucket: "month" } as Column,
  region: { type: "string", nullable: false } as Column,
  amount: { type: "number", nullable: false, measure: { agg: "sum", of: "amount" } } as Column,
};
const env = { params: {}, today: "2026-03-15", locale: "en", columns };
const run = (p: { derive?: Derive[]; steps?: Step[] }) => runPipeline(sales, p, env);
const north = (rows: Row[]) => rows.filter((r) => r.region === "north");

describe("window columns", () => {
  it("read the row before and after, per partition", () => {
    const rows = north(
      run({
        derive: [
          { as: "before", window: { fn: "prev", of: "amount", order: "month", partition: ["region"] } },
          { as: "after", window: { fn: "next", of: "amount", order: "month", partition: ["region"], n: 2 } },
        ],
      }),
    );
    expect(rows.map((r) => r.before)).toEqual([null, 100, 110, 120, 130, 140]);
    expect(rows.map((r) => r.after)).toEqual([120, 130, 140, 150, null, null]);
  });

  it("find the same period last year by date, not by position", () => {
    const rows = north(run({ derive: [{ as: "last_year", window: { fn: "shift", of: "amount", partition: ["region"], by: { along: "month", years: -1 } } }] }));
    expect(rows.map((r) => r.last_year)).toEqual([null, null, null, 100, 110, 120]);
  });

  it("keep running totals that restart each year, and moving averages", () => {
    const rows = north(
      run({
        derive: [
          { as: "ytd", window: { fn: "running", of: "amount", order: "month", partition: ["region", { col: "month", bucket: "year" }] } },
          { as: "avg2", window: { fn: "moving", of: "amount", order: "month", partition: ["region"], n: 2 } },
          { as: "max2", window: { fn: "moving", of: "amount", order: "month", partition: ["region"], n: 2, agg: "max" } },
        ],
      }),
    );
    expect(rows.map((r) => r.ytd)).toEqual([100, 210, 330, 130, 270, 420]);
    expect(rows.map((r) => r.avg2)).toEqual([null, 105, 115, 125, 135, 145]);
    expect(rows.map((r) => r.max2)).toEqual([null, 110, 120, 130, 140, 150]);
  });

  it("rank, take shares of the partition total and fit a trend", () => {
    const rows = run({
      derive: [
        { as: "rank", window: { fn: "rank", of: "amount", partition: ["month"] } },
        { as: "share", window: { fn: "share", of: "amount", partition: ["month"] } },
        { as: "trend", window: { fn: "trend", of: "amount", order: "month", partition: ["region"] } },
      ],
    });
    const first = rows.filter((r) => r.month === months[0]);
    expect(first.map((r) => r.rank)).toEqual([1, 2]);
    expect(first[0].share).toBeCloseTo((100 / 150) * 100, 6);
    expect(sum(first.map((r) => r.share as number))).toBeCloseTo(100, 6);
    // A straight line through equally spaced points is the points themselves.
    expect(north(rows).map((r) => r.trend)).toEqual(north(rows).map((r) => r.amount));
  });

  it("label rows by the first case that holds", () => {
    const rows = run({
      derive: [
        {
          as: "size",
          cases: [
            { when: [["amount", ">=", 140]], then: { en: "large" } },
            { when: [["amount", ">=", 100]], then: { en: "medium" } },
          ],
          else: { en: "small" },
        },
      ],
    });
    expect(north(rows).map((r) => r.size)).toEqual(["medium", "medium", "medium", "medium", "large", "large"]);
    expect(rows.find((r) => r.region === "south")!.size).toBe("small");
  });
});

describe("steps", () => {
  it("filter, regroup by period, sort and keep the top with the rest added up", () => {
    const rows = run({
      steps: [
        {
          filter: [
            {
              any: [
                ["region", "=", "north"],
                ["amount", ">", 70],
              ],
            },
          ],
        },
        {
          group: {
            by: ["month"],
            bucket: { month: "year" },
            measures: [
              { sum: "amount", as: "total" },
              { count: "*", as: "n" },
            ],
          },
        },
        { sort: [["total", "desc"]] },
        { top: { n: 1, rest: { into: "month", label: { en: "Other years" } } } },
      ],
    });
    // 2026: north 130+140+150 and south 75 (only 75 > 70) = 495; 2025: north 330.
    expect(rows).toEqual([
      { month: "2026-01-01", total: 495, n: 4 },
      { month: "Other years", total: 330, n: 3 },
    ]);
  });

  it("forecast whole periods after the last one, flagged", () => {
    const rows = run({
      steps: [{ group: { by: ["month"], measures: [{ sum: "amount", as: "total" }] } }, { forecast: { along: "month", periods: 2, cols: ["total"], flag: "projected" } }],
    });
    const ahead = rows.filter((r) => r.projected === 1);
    expect(ahead.map((r) => r.month)).toEqual(["2026-04-01", "2026-05-01"]);
    expect(rows.filter((r) => r.projected === 0)).toHaveLength(6);
    expect(typeof ahead[0].total).toBe("number");
  });

  it("are checked against the columns as each step leaves them", () => {
    const ok = checkPipeline({ steps: [{ group: { by: ["region"], measures: [{ sum: "amount", as: "total" }] } }, { sort: [["total", "desc"]] }] }, columns, {}, "spec", "en");
    expect(ok.problems).toEqual([]);
    expect(Object.keys(ok.columns).sort()).toEqual(["region", "total"]);
    // After grouping, month is gone.
    const bad = checkPipeline({ steps: [{ group: { by: ["region"], measures: [{ sum: "amount", as: "total" }] } }, { sort: [["month", "asc"]] }] }, columns, {}, "spec", "en");
    expect(bad.problems.length).toBeGreaterThan(0);
    const fn = checkPipeline({ derive: [{ as: "x", window: { fn: "shift", of: "amount" } }] }, columns, {}, "spec", "en");
    expect(fn.problems.length).toBeGreaterThan(0);
  });
});

describe("helpers", () => {
  it("move dates by calendar units, clamping month ends", () => {
    expect(shiftDate("2026-03-31", { months: -1 })).toBe("2026-02-28");
    expect(shiftDate("2024-02-29", { years: 1 })).toBe("2025-02-28");
    expect(shiftDate("2026-01-01", { days: -1 })).toBe("2025-12-31");
    expect(shiftDate("nope", { days: 1 })).toBeNull();
  });

  it("order empties last and numbers numerically", () => {
    expect([3, null, 10, 2].sort(compareValues)).toEqual([2, 3, 10, null]);
  });
});

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
