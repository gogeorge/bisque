import { describe, expect, it } from "vitest";
import type { Column, Row } from "@bisquejs/ir";
import { checkPipeline, describeSteps, forecastSeries, normalQuantile, runPipeline, seasonOf } from "../src";

/** A repeatable pseudo-random sequence, so the noisy series are the same every run. */
function noise(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648 - 0.5;
  };
}
const seasonal = (t: number) => 1000 + 15 * t + 200 * Math.sin((2 * Math.PI * t) / 12) + 80 * Math.cos((4 * Math.PI * t) / 12);

describe("forecastSeries", () => {
  it("finds a yearly pattern and forecasts it", () => {
    const r = noise(3);
    const y = Array.from({ length: 48 }, (_, t) => seasonal(t) + 20 * r());
    const f = forecastSeries(y, { periods: 12, season: 12, range: 80 })!;
    expect(f.method).toBe("seasonal");
    expect(f.season).toBe(12);
    f.points.forEach((p, k) => {
      const truth = seasonal(48 + k);
      expect(Math.abs(p.value - truth) / truth).toBeLessThan(0.04);
      expect(p.low!).toBeLessThan(p.value);
      expect(p.high!).toBeGreaterThan(p.value);
    });
    expect(f.error!).toBeLessThan(4);
    expect(f.heldOut).toBe(12);
    // A straight line would miss the peaks and troughs by far more.
    const line = forecastSeries(y, { periods: 12, method: "linear" })!;
    const miss = (g: typeof f) => g.points.reduce((a, p, k) => a + Math.abs(p.value - seasonal(48 + k)), 0);
    expect(miss(line)).toBeGreaterThan(5 * miss(f));
  });

  it("prefers the simplest model when it is as good: an exact line stays a line", () => {
    const f = forecastSeries([10, 12, 14, 16, 18, 20, 22, 24], { periods: 3, season: 12, range: 80 })!;
    expect(f.method).toBe("linear");
    expect(f.points.map((p) => p.value)).toEqual([26, 28, 30]);
    expect(f.error).toBe(0);
  });

  it("widens the range further out, and keeps totals that cannot be negative at zero or above", () => {
    const r = noise(9);
    const far = Array.from({ length: 30 }, (_, t) => 500 - 1.5 * t + 15 * r());
    const f = forecastSeries(far, { periods: 12, range: 95 })!;
    const width = f.points.map((p) => p.high! - p.low!);
    for (let i = 1; i < width.length; i++) expect(width[i]).toBeGreaterThanOrEqual(width[i - 1] - 1e-9);
    const falling = Array.from({ length: 30 }, (_, t) => Math.max(0, 50 - 2 * t + 10 * r()));
    const g = forecastSeries(falling, { periods: 12, range: 95 })!;
    expect(g.points.every((p) => p.value >= 0 && p.low! >= 0)).toBe(true);
  });

  it("follows a recent change of direction with the damped trend", () => {
    const y = [...Array.from({ length: 20 }, (_, t) => 100 + 5 * t), ...Array.from({ length: 10 }, (_, t) => 200 - 6 * (t + 1))];
    const f = forecastSeries(y, { periods: 4 })!;
    expect(f.method).toBe("trend");
    expect(f.points[0].value).toBeLessThan(y[y.length - 1]);
  });

  it("fills gaps inside the series and counts empty periods at the end", () => {
    const f = forecastSeries([10, null, 30, 40, 50, null], { periods: 1, method: "linear", range: 0 })!;
    // The gap is filled with 20; the empty last period is skipped over, so the forecast is two steps on.
    expect(f.points).toEqual([{ value: 70, low: null, high: null }]);
  });

  it("falls back when a seasonal model is asked for without enough data, and handles tiny series", () => {
    expect(forecastSeries([1, 2, 3, 4, 5], { periods: 2, method: "seasonal", season: 12 })!.method).not.toBe("seasonal");
    expect(forecastSeries([7], { periods: 2 })!.points.map((p) => p.value)).toEqual([7, 7]);
    expect(forecastSeries([null, null], { periods: 2 })).toBeNull();
  });

  it("uses standard normal quantiles for the range", () => {
    expect(normalQuantile(0.9)).toBeCloseTo(1.28155, 4);
    expect(normalQuantile(0.975)).toBeCloseTo(1.95996, 4);
    expect(normalQuantile(0.5)).toBeCloseTo(0, 9);
    expect(seasonOf("month")).toBe(12);
    expect(seasonOf("year")).toBeNull();
  });
});

describe("the forecast step", () => {
  const months = Array.from({ length: 36 }, (_, t) => {
    const d = new Date(Date.UTC(2023, t, 1));
    return d.toISOString().slice(0, 10);
  });
  const rows: Row[] = months.map((month, t) => ({ month, revenue: Math.round(seasonal(t)) }));
  const columns: Record<string, Column> = {
    month: { type: "date", nullable: false, bucket: "month" } as Column,
    revenue: { type: "number", nullable: false, measure: { agg: "sum", of: "amount" }, label: "revenue" } as Column,
  };
  const env = { params: {}, today: "2026-01-15", locale: "en", columns };

  it("adds flagged periods with a likely range, seasonal by default for months", () => {
    const out = runPipeline(rows, { steps: [{ forecast: { along: "month", periods: 6, cols: ["revenue"], flag: "projected" } }] }, env);
    const ahead = out.filter((r) => r.projected === 1);
    expect(ahead.map((r) => r.month)).toEqual(["2026-01-01", "2026-02-01", "2026-03-01", "2026-04-01", "2026-05-01", "2026-06-01"]);
    ahead.forEach((r, k) => {
      expect(Math.abs((r.revenue as number) - seasonal(36 + k)) / seasonal(36 + k)).toBeLessThan(0.03);
      expect((r.revenue_low as number) <= (r.revenue as number) && (r.revenue as number) <= (r.revenue_high as number)).toBe(true);
    });
    expect(out.filter((r) => r.projected === 0).every((r) => r.revenue_low === null && r.revenue_high === null)).toBe(true);
  });

  it("is checked: range columns must be new names, and seasonal needs a pattern length", () => {
    const ok = checkPipeline({ steps: [{ forecast: { along: "month", periods: 3, cols: ["revenue"], flag: "f" } }] }, columns, {}, "spec", "en");
    expect(ok.problems).toEqual([]);
    expect(ok.columns.revenue_low.label).toBe("revenue, low");
    const clash = checkPipeline({ steps: [{ forecast: { along: "month", periods: 3, cols: ["revenue"], flag: "revenue_high" } }] }, columns, {}, "spec", "en");
    expect(clash.problems.length).toBeGreaterThan(0);
    const yearly = { ...columns, month: { ...columns.month, bucket: "year" } as Column };
    const noSeason = checkPipeline({ steps: [{ forecast: { along: "month", periods: 3, cols: ["revenue"], flag: "f", method: "seasonal" } }] }, yearly, {}, "spec", "en");
    expect(noSeason.problems.some((p) => p.path.endsWith("forecast.season"))).toBe(true);
    const none = checkPipeline({ steps: [{ forecast: { along: "month", periods: 3, cols: ["revenue"], flag: "f", range: 0 } }] }, columns, {}, "spec", "en");
    expect(none.columns.revenue_low).toBeUndefined();
  });

  it("is described in words, method and range included", () => {
    const words = describeSteps([{ forecast: { along: "month", periods: 6, cols: ["revenue"], flag: "f" } }], {
      label: (c) => c,
      param: (p) => p,
      value: (v) => String(v),
      text: (t) => Object.values(t)[0],
    });
    expect(words).toEqual([
      "Adds 6 forecast periods of revenue, with whichever of a straight line, a damped trend or a trend with a repeating pattern best predicted the latest periods when they were held back, with the range it should fall in 80% of the time (a projection, not data).",
    ]);
  });
});
