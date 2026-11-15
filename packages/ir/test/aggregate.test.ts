import { describe, expect, it } from "vitest";
import { defineBisque, toManifest, z } from "@bisque/contract";
import { bucketDate, compileSql, resolveMatches, runIR, scopedTable, validateIR } from "../src";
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
  const names = ["Metro", "Kometa", "TABAC", "Stable Foods", "Mega Image", "Mega Store"];
  const resolve = (lit: string) =>
    resolveMatches({ scan: "t", where: [["name", "match", [lit]]], select: ["id"], limit: 5 } as never, () => names.map((name, i) => ({ id: String(i), name })), m).resolution[0];

  it("prefers a name that starts with the words, then a word that does, then any", () => {
    expect(resolve("met")).toMatchObject({ status: "unique", values: ["Metro"] });
    expect(resolve("tab")).toMatchObject({ status: "unique", values: ["TABAC"] });
    expect(resolve("foods")).toMatchObject({ status: "unique", values: ["Stable Foods"] });
    expect(resolve("eta")).toMatchObject({ status: "unique", values: ["Kometa"] });
  });

  it("still asks when the best tier holds several", () => {
    expect(resolve("mega")).toMatchObject({ status: "ambiguous", values: ["Mega Image", "Mega Store"] });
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
