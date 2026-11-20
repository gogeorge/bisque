import { describe, expect, it } from "vitest";
import { defineBisque, toManifest, z } from "@bisque/contract";
import { applyCompute, bucketDate, compileSql, resolveMatches, runIR, scopedTable, validateIR } from "../src";
it("sums and averages numbers that arrive as strings, and skips what is not a number", () => {
  const m = toManifest(defineBisque({ app: "a", version: "1.0.0", resources: { t: { fields: { id: z.string(), v: z.number() } } }, slots: { s: { accepts: ["spec"] } } }));
  const rows = [
    { id: "1", v: "1" },
    { id: "2", v: "2" },
    { id: "3", v: 3 },
    { id: "4", v: "n/a" },
    { id: "5", v: null },
  ];
  const r = runIR(
    {
      scan: "t",
      measures: [
        { sum: "v", as: "s" },
        { avg: "v", as: "a" },
      ],
      limit: 1,
    },
    () => rows as never,
    { manifest: m },
  );
  expect(r.rows[0]).toEqual({ s: 6, a: 2 });
});

it("compares, sorts and takes min and max of number fields that arrive as strings as numbers", () => {
  const m = toManifest(defineBisque({ app: "a", version: "1.0.0", resources: { t: { fields: { id: z.string(), v: z.number() } } }, slots: { s: { accepts: ["spec"] } } }));
  const rows = [
    { id: "a", v: "9" },
    { id: "b", v: "10" },
    { id: "c", v: "100" },
  ];
  const run = (ir: object) => runIR({ scan: "t", limit: 10, ...ir } as never, () => rows as never, { manifest: m }).rows;
  expect(run({ select: ["id"], orderBy: [["v", "asc"]] })).toEqual([{ id: "a" }, { id: "b" }, { id: "c" }]);
  expect(run({ select: ["id", "v"], where: [["v", ">", 9]], orderBy: [["v", "desc"]] })).toEqual([
    { id: "c", v: 100 },
    { id: "b", v: 10 },
  ]);
  expect(
    run({
      measures: [
        { min: "v", as: "lo" },
        { max: "v", as: "hi" },
      ],
    }),
  ).toEqual([{ lo: 9, hi: 100 }]);
});

describe("match", () => {
  const m = toManifest(
    defineBisque({
      app: "a",
      version: "1.0.0",
      resources: { t: { fields: { id: z.string(), name: z.string() }, values: { name: "share" } } },
      slots: { s: { accepts: ["spec"] } },
    }),
  );
  const names = ["Alder", "Valdero", "Brightway", "Upbright Foods", "Corvo Market", "Corvo Store"];
  const resolve = (lit: string) =>
    resolveMatches({ scan: "t", where: [["name", "match", [lit]]], select: ["id"], limit: 5 } as never, () => names.map((name, i) => ({ id: String(i), name })), m).resolution[0];

  it("prefers a name that starts with the words, then a word that does, then any", () => {
    expect(resolve("ald")).toMatchObject({ status: "unique", values: ["Alder"] });
    expect(resolve("bri")).toMatchObject({ status: "unique", values: ["Brightway"] });
    expect(resolve("foods")).toMatchObject({ status: "unique", values: ["Upbright Foods"] });
    expect(resolve("dero")).toMatchObject({ status: "unique", values: ["Valdero"] });
  });

  it("still asks when the best tier holds several", () => {
    expect(resolve("corvo")).toMatchObject({ status: "ambiguous", values: ["Corvo Market", "Corvo Store"] });
    expect(resolve("zzz")).toMatchObject({ status: "unmatched" });
  });
});

describe("date buckets", () => {
  it("round to the start of the day, ISO week, month, quarter and year, in UTC", () => {
    // 2026-11-15 is a Sunday; its ISO week starts on Monday 2026-11-09.
    expect(bucketDate("2026-11-15", "week")).toBe("2026-11-09");
    expect(bucketDate("2026-11-09", "week")).toBe("2026-11-09");
    expect(bucketDate("2027-01-01", "week")).toBe("2026-12-28");
    expect(bucketDate("2026-11-15T23:30:00-02:00", "day")).toBe("2026-11-16");
    expect(bucketDate("2026-11-15", "month")).toBe("2026-11-01");
    expect(bucketDate("2026-08-31", "quarter")).toBe("2026-07-01");
    expect(bucketDate("2026-12-31", "year")).toBe("2026-01-01");
    expect([bucketDate(null, "day"), bucketDate("", "day"), bucketDate("soon", "day")]).toEqual([null, null, null]);
  });

  const m = toManifest(
    defineBisque({
      app: "a",
      version: "1.0.0",
      resources: { t: { fields: { id: z.string(), at: z.iso.date(), name: z.string(), n: z.number() } } },
      slots: { s: { accepts: ["spec"] } },
    }),
  );
  const v = (ir: object) => validateIR({ scan: "t", limit: 10, ...ir }, m, { role: "member" });

  it("validate as columns of type date, usable in groupBy, where, select and orderBy", () => {
    const r = v({
      bucket: [{ field: "at", by: "month", as: "month" }],
      where: [["month", ">=", "2026-01-01"]],
      groupBy: ["month"],
      measures: [{ sum: "n", as: "total" }],
      orderBy: [["month", "asc"]],
    });
    expect(r.problems).toEqual([]);
    expect(r.columns.month).toMatchObject({ type: "date", label: "month of at" });
  });

  it("refuse non-date fields, names that shadow a field or repeat, and unknown units", () => {
    expect(v({ bucket: [{ field: "name", by: "month", as: "m" }], select: ["m"] }).problems.map((p) => p.message)).toContainEqual(expect.stringMatching(/round date fields/));
    expect(v({ bucket: [{ field: "at", by: "month", as: "name" }], select: ["name"] }).problems.map((p) => p.message)).toContainEqual(expect.stringMatching(/already a field/));
    expect(
      v({
        bucket: [
          { field: "at", by: "month", as: "m" },
          { field: "at", by: "year", as: "m" },
        ],
        select: ["m"],
      }).ok,
    ).toBe(false);
    expect(v({ bucket: [{ field: "at", by: "fortnight", as: "m" }], select: ["m"] }).ok).toBe(false);
    expect(v({ bucket: [{ field: "at", by: "month", as: "bad name" }], select: ["id"] }).ok).toBe(false);
  });

  it("compile to fixed SQL around a quoted field, never to text from the request", () => {
    const q = compileSql({ scan: "t", bucket: [{ field: "at", by: "week", as: "wk" }], groupBy: ["wk"], measures: [{ count: "*", as: "n" }], limit: 5 } as never, {
      manifest: m,
      from: (r) => scopedTable(r, { tenant: "x" }),
    });
    expect(q.text).toContain(`to_char(date_trunc('week', (t0."at")::timestamp), 'YYYY-MM-DD') as "wk"`);
    expect(q.text).toContain(`group by to_char(date_trunc('week', (t0."at")::timestamp), 'YYYY-MM-DD')`);
  });
});

describe("calculated columns", () => {
  it("work out ratio, share, running total, change and % change over the rows shown, in order", () => {
    const rows = [
      { w: "a", sales: 100, pieces: 10 },
      { w: "b", sales: 300, pieces: 20 },
      { w: "c", sales: 0, pieces: 0 },
      { w: "d", sales: null, pieces: 5 },
    ];
    const out = applyCompute(rows, [
      { ratio: ["sales", "pieces"], as: "per_piece" },
      { share: "sales", as: "share" },
      { running: "sales", as: "cum" },
      { change: "sales", as: "delta" },
      { pctChange: "sales", as: "pct" },
      { ratio: ["delta", "sales"], as: "of_sales", percent: true },
    ]);
    expect(out.map((r) => [r.per_piece, r.share, r.cum, r.delta, r.pct])).toEqual([
      [10, 25, 100, null, null],
      [15, 75, 400, 200, 200],
      [null, 0, 400, -300, -100],
      [null, null, 400, null, null],
    ]);
    expect(out[1].of_sales).toBe(66.666667);
    expect(rows[0]).not.toHaveProperty("share");
  });

  const m = toManifest(
    defineBisque({
      app: "a",
      version: "1.0.0",
      resources: { t: { fields: { id: z.string(), g: z.string(), n: z.number(), at: z.iso.date() } } },
      slots: { s: { accepts: ["spec"] } },
    }),
  );
  const base = {
    scan: "t",
    groupBy: ["g"],
    measures: [
      { sum: "n", as: "total" },
      { count: "*", as: "rows" },
    ],
    limit: 10,
  };

  it("validate as number columns that later steps and encodings can use", () => {
    const v = validateIR(
      {
        ...base,
        compute: [
          { share: "total", as: "pct" },
          { running: "pct", as: "cum_pct" },
        ],
      },
      m,
      { role: "member" },
    );
    expect(v.problems).toEqual([]);
    expect(v.columns.pct).toMatchObject({ type: "number", unit: "%", label: "share of total" });
  });

  it("refuse text inputs, unknown or later columns, name clashes and ordering by a calculated column", () => {
    const msgs = (compute: unknown, extra: object = {}) => validateIR({ ...base, ...extra, compute }, m, { role: "member" }).problems.map((p) => p.message);
    expect(msgs([{ share: "g", as: "x" }])).toContainEqual(expect.stringMatching(/needs number columns/));
    expect(
      msgs([
        { running: "later", as: "x" },
        { share: "total", as: "later" },
      ]),
    ).toContainEqual(expect.stringMatching(/not an output column/));
    expect(msgs([{ share: "total", as: "rows" }])).toContainEqual(expect.stringMatching(/already a column/));
    expect(msgs([{ share: "total", as: "pct" }], { orderBy: [["pct", "desc"]] })).toContainEqual(expect.stringMatching(/calculated after the rows are ordered/));
    expect(validateIR({ ...base, compute: [{ formula: "total*2", as: "x" }] }, m, { role: "member" }).ok).toBe(false);
  });

  it("give the same rows in memory as the query returns, limit included", () => {
    const rows = [
      { id: "1", g: "x", n: 5, at: "2026-01-01" },
      { id: "2", g: "y", n: 15, at: "2026-01-02" },
      { id: "3", g: "z", n: 30, at: "2026-01-03" },
    ];
    const r = runIR({ ...base, orderBy: [["total", "desc"]], limit: 2, compute: [{ share: "total", as: "pct" }] } as never, () => rows as never, { manifest: m });
    expect(r.rows.map((x) => x.pct)).toEqual([66.666667, 33.333333]);
  });
});
