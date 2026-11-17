import { describe, expect, it } from "vitest";
import { buildReference, toManifest } from "@bisque/contract";
import { contract } from "../../../examples/4caster-fixture/src";
import { describeDraft, validateDraft, type Draft } from "../src";

const m = toManifest(contract);
const draft = (measures: unknown[], encode: Record<string, unknown>, component = "kpi"): Draft =>
  ({
    kind: "spec",
    body: { component, title: { en: "Sales", ro: "Vânzări" }, data: { scan: "sales", measures, limit: 1 }, encode },
    manifest: { reads: ["sales"], acts: [] },
    placement: { slot: "month.below-table" },
  }) as unknown as Draft;

describe("metrics in views", () => {
  it("validate by name, and the card says the number is the app's own definition", () => {
    const d = draft([{ metric: "sales_value", as: "value" }], { value: "value" });
    expect(validateDraft(d, m, { role: "member" }).problems).toEqual([]);
    expect(describeDraft(d, m, { locale: "en" }).lines[0]).toBe("Sales value (as the app defines it).");
  });

  it("name a filtered measure's own filter in words", () => {
    const d = draft([{ sum: "qty_pieces", as: "big", where: [["qty_pieces", ">=", 50]] }], { value: "big" });
    expect(validateDraft(d, m, { role: "member" }).ok).toBe(true);
    expect(describeDraft(d, m, { locale: "en" }).lines[0]).toMatch(/^Sum of pieces, counting only pieces .*50/);
  });

  it("let a ratio metric's parts be shown too", () => {
    const d = draft([{ metric: "avg_price", as: "price" }], { items: [{ value: "price" }, { value: "price_numerator" }] }, "stats");
    expect(validateDraft(d, m, { role: "member" }).problems).toEqual([]);
  });

  it("are listed for the model with their definitions", () => {
    const ref = buildReference(m);
    expect(ref).toContain('metric avg_price = "average price per piece" on sales: sales_value ÷ pieces_sold [money]');
    expect(ref).toContain('metric open_campaigns = "open campaigns" on campaigns: count of campaigns where status in ["planned","active"]');
    expect(ref).toContain('measure them as { "metric": name, "as": col }');
  });
});

describe("worth checking", () => {
  const view = (scan: string, measures: unknown[], where: unknown[] = []) =>
    ({
      kind: "spec",
      body: { component: "kpi", title: { en: "X" }, data: { scan, where, measures, limit: 1 }, encode: { value: "v" } },
      manifest: { reads: [scan], acts: [] },
      placement: { slot: "month.below-table" },
    }) as unknown as Draft;
  const checks = (d: Draft) => describeDraft(d, m, { locale: "en" }).checks;

  it("names the number it does not add up", () => {
    expect(checks(view("sales", [{ metric: "pieces_sold", as: "v" }]))).toEqual([]);
    expect(checks(view("stock_lots", [{ sum: "qty_pieces", as: "v" }]))).toEqual([]);
    expect(checks(view("sales", [{ sum: "qty_pieces", as: "v" }]))[0]).toBe("Adds up pieces, not sales value (RON).");
  });

  it("names the other date when one picks the period", () => {
    expect(checks(view("order_lines", [{ count: "*", as: "v" }], [["month", "=", "2026-10-01"]]))).toContain("Uses month to pick the period, not delivery date.");
  });

  it("flags a number worked out by hand where the app defines its own", () => {
    // The average of each line's value is not the average price per piece.
    expect(checks(view("sales", [{ avg: "value_ron", as: "v" }]))).toContain(
      "Worked out here, not from the app's defined numbers (sales value, pieces sold, average price per piece).",
    );
    // The same definition written out by hand is not flagged.
    expect(checks(view("sales", [{ sum: "value_ron", as: "v" }])).some((x) => x.startsWith("Worked out"))).toBe(false);
  });
});
