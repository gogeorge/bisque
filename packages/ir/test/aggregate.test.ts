import { expect, it } from "vitest";
import { defineBisque, toManifest, z } from "@bisque/contract";
import { runIR } from "../src";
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
