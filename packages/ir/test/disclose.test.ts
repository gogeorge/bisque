import { describe, expect, it } from "vitest";
import { buildReference, contractDiff, contractHash, defineBisque, ref, toManifest, z, breakingChanges, type ResourceInput } from "@bisquejs/contract";
import { runIR, validateIR, type IR, type Row } from "../src";

const payslips: ResourceInput = {
  fields: { id: z.string(), employee_id: ref("employees"), month: z.string().date(), net: z.number().nullable() },
  disclose: { net: "aggregate" },
  discloseOver: { min: 3, per: "employee_id" },
};
const employees: ResourceInput = {
  fields: { id: z.string(), name: z.string(), team: z.string(), salary: z.number() },
  disclose: { salary: "aggregate" },
  discloseOver: { min: 3 },
};
const make = (r: Record<string, ResourceInput> = { employees, payslips }) => toManifest(defineBisque({ app: "hr", resources: r }));
const m = make();

const staff: Row[] = [
  { id: "e1", name: "Ana", team: "ops", salary: 10 },
  { id: "e2", name: "Bo", team: "ops", salary: 20 },
  { id: "e3", name: "Cy", team: "ops", salary: 30 },
  { id: "e4", name: "Di", team: "law", salary: 99 },
];
// Di has four payslips: many rows, one person.
const slips: Row[] = [
  ...["01", "02", "03", "04"].map((x) => ({ id: `d${x}`, employee_id: "e4", month: `2026-${x}-01`, net: 9 })),
  ...["e1", "e2", "e3"].map((e, i) => ({ id: `s${i}`, employee_id: e, month: "2026-05-01", net: i + 1 })),
  { id: "x", employee_id: "e4", month: "2026-06-01", net: null },
];
const run = (ir: IR) => {
  expect(validateIR(ir, m).problems).toEqual([]);
  return runIR(ir, (r) => (r === "employees" ? staff : slips), { manifest: m }).rows;
};
const codes = (ir: unknown) => validateIR(ir, m).problems.map((p) => p.code);

describe("aggregate-only fields", () => {
  it("answers totals over enough records and leaves the rest empty", () => {
    expect(
      run({
        scan: "employees",
        groupBy: ["team"],
        measures: [
          { avg: "salary", as: "a" },
          { sum: "salary", as: "s" },
          { count: "*", as: "n" },
        ],
        orderBy: [["team", "asc"]],
        limit: 10,
      }),
    ).toEqual([
      { team: "law", a: null, s: null, n: 1 },
      { team: "ops", a: 20, s: 60, n: 3 },
    ]);
  });

  it("counts people, not rows, with per", () => {
    expect(run({ scan: "payslips", groupBy: ["month"], bucket: { month: "year" }, measures: [{ sum: "net", as: "s" }], limit: 10 })).toEqual([{ month: "2026-01-01", s: 42 }]);
    expect(run({ scan: "payslips", where: [["employee_id", "=", "e4"]], measures: [{ sum: "net", as: "s" }], limit: 10 })).toEqual([{ s: null }]);
  });

  it("counts a joined resource by its key, so repeated rows of one record do not add up", () => {
    const ir: IR = {
      scan: "payslips",
      join: [{ on: "employee_id", to: "employees" }],
      groupBy: ["employees.team"],
      measures: [{ avg: "employees.salary", as: "a" }],
      orderBy: [["employees.team", "asc"]],
      limit: 10,
    };
    expect(run(ir)).toEqual([
      { "employees.team": "law", a: null },
      { "employees.team": "ops", a: 20 },
    ]);
  });

  it("applies the measure's own filter before counting", () => {
    expect(run({ scan: "employees", measures: [{ sum: "salary", as: "s", where: [["name", "=", "Di"]] }], limit: 1 })).toEqual([{ s: null }]);
  });

  it("does not tell a hidden value through having or sorting", () => {
    expect(run({ scan: "employees", groupBy: ["team"], measures: [{ sum: "salary", as: "s" }], having: [["s", ">", 50]], limit: 10 })).toEqual([{ team: "ops", s: 60 }]);
  });

  it.each<[string, Record<string, unknown>]>([
    ["select", { select: ["name", "salary"] }],
    ["groupBy", { groupBy: ["salary"], measures: [{ count: "*", as: "n" }] }],
    ["where", { select: ["name"], where: [["salary", ">", 50]] }],
    ["a nested where", { select: ["name"], where: [{ any: [["name", "=", "x"], { all: [["salary", ">", 50]] }] }] }],
    ["a measure's where", { measures: [{ count: "*", as: "n", where: [["salary", ">", 50]] }] }],
    ["max", { measures: [{ max: "salary", as: "x" }] }],
    ["min", { measures: [{ min: "salary", as: "x" }] }],
    ["percentile", { measures: [{ percentile: "salary", p: 0.5, as: "x" }] }],
    ["stddev", { measures: [{ stddev: "salary", as: "x" }] }],
    ["countDistinct", { measures: [{ countDistinct: "salary", as: "x" }] }],
  ])("refuses %s, in the validator and again in the executor", (_, rest) => {
    const ir = { scan: "employees", limit: 10, ...rest };
    expect(codes(ir)).toContain("aggregate_only");
    expect(() => runIR(ir as IR, () => staff, { manifest: m })).toThrow(/rejected/);
  });

  it("tells the model the rule and leaves other contracts' text and hash alone", async () => {
    expect(buildReference(m)).toContain("aggregate only: net (use only as a sum, avg or count measure");
    expect(buildReference(m)).toContain("fewer than 3 different employee_id values");
    const plain = make({ employees: { fields: employees.fields } });
    expect(JSON.stringify(plain)).not.toContain("disclose");
    expect(await contractHash(plain)).not.toBe(await contractHash(make({ employees })));
  });

  it("shows protection added and removed in the contract diff", () => {
    const open = make({ employees: { fields: employees.fields } });
    const shut = make({ employees });
    expect(breakingChanges(contractDiff(open, shut)).map((c) => c.kind)).toEqual(["disclose.added"]);
    expect(contractDiff(shut, open).changes).toEqual([{ kind: "disclose.removed", resource: "employees", field: "salary" }]);
    const { salary: _, ...rest } = employees.fields;
    const renamed = make({ employees: { fields: { ...rest, pay: z.number().meta({ renamedFrom: "salary" }) } } });
    expect(contractDiff(shut, renamed).changes).toContainEqual({ kind: "disclose.removed", resource: "employees", field: "pay" });
  });

  it.each<[string, Partial<ResourceInput>]>([
    ["an undeclared field", { disclose: { nope: "aggregate" } }],
    ["the key", { disclose: { id: "aggregate" } }],
    ["text", { disclose: { name: "aggregate" } }],
    ["a shared field", { values: { salary: "share" } }],
    ["a minimum of one", { discloseOver: { min: 1 } }],
    ["an undeclared per", { discloseOver: { per: "nope" } }],
    ["discloseOver alone", { disclose: undefined }],
  ])("refuses a contract that marks %s", (_, change) => {
    expect(() => make({ employees: { ...employees, ...change } })).toThrow(/Invalid/);
  });
});
