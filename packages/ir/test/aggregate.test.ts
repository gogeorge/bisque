import { describe, expect, it } from "vitest";
import { defineBisque, toManifest, z } from "@bisque/contract";
import { resolveMatches, runIR } from "../src";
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
