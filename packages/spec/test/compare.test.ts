import { describe, expect, it } from "vitest";
import { toManifest } from "@bisque/contract";
import { contract } from "../../../examples/4caster-fixture/src";
import { describeDraft, validateDraft, type Draft } from "../src";

const m = toManifest(contract);

export const monthKpi = (compare: unknown, where: unknown[] = [["month", "=", { param: "month" }]]): Draft =>
  ({
    kind: "spec",
    body: {
      component: "kpi",
      title: { en: "Sales this month", ro: "Vânzări luna aceasta" },
      data: { scan: "sales", where, measures: [{ sum: "value_ron", as: "value" }], limit: 1 },
      params: { month: { bind: "host.context.month" } },
      encode: { value: "value", format: "money", compare },
    },
    manifest: { reads: ["sales"], acts: [] },
    placement: { slot: "month.below-table" },
  }) as unknown as Draft;

describe("compare with the previous period", () => {
  it("validates on a number whose query filters on the field", () => {
    const v = validateDraft(monthKpi({ field: "month", by: "month" }), m, { role: "member" });
    expect(v.problems).toEqual([]);
    expect(v.ok).toBe(true);
  });

  it("is refused without a filter to move back, on a non-date field, or with an unknown unit", () => {
    const none = validateDraft(monthKpi({ field: "month", by: "month" }, []), m, { role: "member" });
    expect(none.problems.map((p) => p.path)).toContain("body.encode.compare.field");
    expect(none.problems[0].message).toMatch(/no filter on month/);
    const number = validateDraft(monthKpi({ field: "qty_pieces", by: "month" }, [["qty_pieces", ">", 0]]), m, { role: "member" });
    expect(number.problems[0].message).toMatch(/is number/);
    expect(validateDraft(monthKpi({ field: "month", by: "fortnight" }), m, { role: "member" }).ok).toBe(false);
  });

  it("works on stats too, for every number in the row", () => {
    const d = monthKpi(undefined) as unknown as { body: Record<string, unknown> };
    d.body = {
      ...d.body,
      component: "stats",
      data: {
        scan: "sales",
        where: [["month", "=", { param: "month" }]],
        measures: [
          { sum: "value_ron", as: "value" },
          { count: "*", as: "lines" },
        ],
        limit: 1,
      },
      encode: { items: [{ value: "value" }, { value: "lines" }], compare: { field: "month", by: "year", better: "up" } },
    };
    expect(validateDraft(d, m, { role: "member" }).problems).toEqual([]);
  });

  it("is described in words", () => {
    const d = describeDraft(monthKpi({ field: "month", by: "month", better: "down" }), m, { locale: "en" });
    expect(d.lines.join(" ")).toMatch(/Compares with the previous month, from the same filters with month moved back a month; a fall shows as good\./);
  });
});
