import { describe, expect, it } from "vitest";
import { toManifest } from "@bisque/contract";
import { contract } from "../../../examples/4caster-fixture/src";
import { periodProblems, previousPeriod, shiftDate, type IR } from "../src";

const m = toManifest(contract);

describe("shiftDate", () => {
  it("moves days, weeks, months, quarters and years back", () => {
    expect(shiftDate("2026-03-01", "day", -1)).toBe("2026-02-28");
    expect(shiftDate("2026-03-10", "week", -1)).toBe("2026-03-03");
    expect(shiftDate("2026-11-01", "month", -1)).toBe("2026-10-01");
    expect(shiftDate("2026-01-15", "month", -1)).toBe("2025-12-15");
    expect(shiftDate("2026-05-20", "quarter", -1)).toBe("2026-02-20");
    expect(shiftDate("2024-02-29", "year", -1)).toBe("2023-02-28");
  });

  it("keeps the end of a month the end of a month, and clamps other days", () => {
    expect(shiftDate("2026-11-30", "month", -1)).toBe("2026-10-31");
    expect(shiftDate("2026-03-31", "month", -1)).toBe("2026-02-28");
    expect(shiftDate("2026-03-30", "month", -1)).toBe("2026-02-28");
    expect(shiftDate("2026-03-15", "month", -1)).toBe("2026-02-15");
  });

  it("keeps a time of day, and reads month and year strings", () => {
    expect(shiftDate("2026-11-15T09:30:00Z", "month", -1)).toBe("2026-10-15T09:30:00Z");
    expect(shiftDate("2026-01", "month", -1)).toBe("2025-12");
    expect(shiftDate("2026-01", "quarter", -1)).toBe("2025-10");
    expect(shiftDate("2026", "year", -1)).toBe("2025");
  });

  it("refuses what it cannot move rather than guessing", () => {
    expect(shiftDate("2026-01", "day", -1)).toBeNull();
    expect(shiftDate("2026", "month", -1)).toBeNull();
    expect(shiftDate("Alder Foods", "month", -1)).toBeNull();
    expect(shiftDate("2026-02-30", "month", -1)).toBeNull();
    expect(shiftDate(42, "year", -1)).toBeNull();
    expect(shiftDate(null, "month", -1)).toBeNull();
  });
});

const monthly: IR = {
  scan: "sales",
  where: [
    ["month", "=", { param: "month" }],
    ["qty_pieces", ">", 0],
  ],
  measures: [{ sum: "value_ron", as: "value" }],
  limit: 1,
};

describe("previousPeriod", () => {
  it("resolves the period's filter and moves only that one back", () => {
    const prev = previousPeriod(monthly, "month", "month", { params: { month: "2026-10-01" } })!;
    expect(prev.where).toEqual([
      ["month", "=", "2026-09-01"],
      ["qty_pieces", ">", 0],
    ]);
    expect(prev.measures).toEqual(monthly.measures);
    // The original is untouched.
    expect(monthly.where?.[0]).toEqual(["month", "=", { param: "month" }]);
  });

  it("moves a range relative to today, and every value of a list", () => {
    const last30: IR = {
      scan: "order_lines",
      where: [
        ["delivery_date", ">=", { today: -30 }],
        ["delivery_date", "<", { today: 0 }],
      ],
      measures: [{ count: "*", as: "n" }],
      limit: 1,
    };
    expect(previousPeriod(last30, "delivery_date", "month", { today: "2026-11-15" })!.where).toEqual([
      ["delivery_date", ">=", "2026-09-16"],
      ["delivery_date", "<", "2026-10-15"],
    ]);
    const months: IR = { scan: "sales", where: [["month", "in", ["2026-10-01", "2026-11-01"]]], measures: [{ count: "*", as: "n" }], limit: 1 };
    expect(previousPeriod(months, "month", "year")!.where).toEqual([["month", "in", ["2025-10-01", "2025-11-01"]]]);
  });

  it("gives up when there is no period filter, or a value is not a date", () => {
    expect(previousPeriod({ ...monthly, where: [["qty_pieces", ">", 0]] }, "month", "month")).toBeNull();
    expect(previousPeriod(monthly, "month", "month", { params: {} })).toBeNull();
    expect(previousPeriod(monthly, "month", "month", { params: { month: "October" } })).toBeNull();
    expect(previousPeriod({ ...monthly, where: [["month", "notNull"]] }, "month", "month")).toBeNull();
  });
});

describe("periodProblems", () => {
  it("accepts a date-like field the query filters on", () => {
    expect(periodProblems(monthly, "month", m)).toEqual([]);
  });

  it("names what is missing", () => {
    expect(periodProblems({ ...monthly, where: [] }, "month", m)[0].message).toMatch(/no filter on month/);
    expect(periodProblems(monthly, "qty_pieces", m)[0].message).toMatch(/qty_pieces is number/);
    expect(periodProblems(monthly, "nope", m)[0].code).toBe("unknown_field");
  });
});
