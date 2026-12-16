import { describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { contract, createHostState, derivedResources, monthTableSalesTotal, seedStore, DEMO_TODAY } from "../../../examples/4caster-fixture/src";
import { toManifest, type ContractManifest } from "@bisquejs/contract";
import { memoryExecutor, runIR, validateIR, type IR } from "../src";

const m = toManifest(contract);
const store = seedStore();
const exec = memoryExecutor(() => store, derivedResources);
const run = (ir: IR, params: Record<string, unknown> = {}) => exec.run(ir, { manifest: m, params, today: DEMO_TODAY });

/** Listing 3's query. */
const sankeyIR: IR = {
  scan: "sales",
  join: [
    { on: "key_account_id", to: "key_accounts" },
    { on: "product_id", to: "products" },
  ],
  where: [["month", "=", { param: "month" }]],
  groupBy: ["key_accounts.name", "products.name"],
  measures: [{ sum: "value_ron", as: "value" }],
  orderBy: [["value", "desc"]],
  limit: 400,
};

describe("validateIR", () => {
  it("accepts Listing 3 and reports what it touches", () => {
    const v = validateIR(sankeyIR, m, { reads: ["sales", "key_accounts", "products"], params: { month: "string" } });
    expect(v.problems).toEqual([]);
    expect(v.touched).toEqual(["sales", "key_accounts", "products"]);
    expect(Object.keys(v.columns)).toEqual(["key_accounts.name", "products.name", "value"]);
    expect(v.params).toEqual(["month"]);
  });

  it("rejects an undeclared join, an undeclared read and a missing or oversized limit", () => {
    const badJoin = validateIR({ ...sankeyIR, join: [{ on: "month", to: "products" }] }, m);
    expect(badJoin.problems.map((p) => p.code)).toContain("undeclared_join");
    const wrongTarget = validateIR({ ...sankeyIR, join: [{ on: "product_id", to: "key_accounts" }] }, m);
    expect(wrongTarget.problems[0].message).toMatch(/references products, not key_accounts/);
    const undeclared = validateIR(sankeyIR, m, { reads: ["sales"] });
    expect(undeclared.problems.filter((p) => p.code === "undeclared_read")).toHaveLength(2);
    const { limit, ...noLimit } = sankeyIR;
    expect(validateIR(noLimit, m).problems[0]).toMatchObject({ path: "limit", code: "schema" });
    expect(validateIR({ ...sankeyIR, limit: 50_000 }, m).problems[0].code).toBe("limit");
  });

  it("rejects unknown fields, unqualified joined fields and bad aggregates", () => {
    const v = validateIR({ ...sankeyIR, groupBy: ["name"], measures: [{ sum: "month", as: "value" }] }, m);
    expect(v.problems.map((p) => p.code)).toEqual(["unknown_field", "type"]);
    expect(v.problems[0].message).toMatch(/qualify fields of joined resources/);
  });

  it("checks params against the declared set", () => {
    expect(validateIR(sankeyIR, m, { params: {} }).problems[0].code).toBe("unknown_param");
  });

  it("rejects unknown keys (no smuggled SQL or URLs)", () => {
    expect(validateIR({ ...sankeyIR, sql: "select * from profiles" }, m).ok).toBe(false);
  });
});

describe("Proposition 1: bounded reach", () => {
  const refEdges = (mm: ContractManifest) =>
    Object.entries(mm.resources).flatMap(([r, res]) =>
      Object.entries(res.fields)
        .filter(([, d]) => d.ref)
        .map(([f, d]) => ({ from: r, field: f, to: d.ref! })),
    );
  const names = Object.keys(m.resources);
  const fields = (r: string) => Object.keys(m.resources[r].fields);

  it("every accepted query touches only declared reads, reachable along declared refs", () => {
    const joinArb = fc.record({
      on: fc.oneof(fc.constantFrom(...names.flatMap((r) => fields(r).map((f) => `${r}.${f}`))), fc.constantFrom(...names.flatMap(fields))),
      to: fc.constantFrom(...names),
    });
    const irArb = fc.record({
      scan: fc.constantFrom(...names),
      join: fc.array(joinArb, { maxLength: 3 }),
      select: fc.constant(["id"]),
      limit: fc.integer({ min: 1, max: 1000 }),
    });
    const readsArb = fc.subarray(names);
    fc.assert(
      fc.property(irArb, readsArb, (ir, reads) => {
        const v = validateIR(ir, m, { reads });
        if (!v.ok) return true;
        // Every touched resource is declared…
        if (!v.touched.every((r) => reads.includes(r))) return false;
        // …and reachable from scan along declared edges.
        const reached = new Set([ir.scan]);
        for (const j of ir.join) {
          const [res, f] = j.on.includes(".") ? j.on.split(".") : [ir.scan, j.on];
          if (!reached.has(res) || !refEdges(m).some((e) => e.from === res && e.field === f && e.to === j.to)) return false;
          reached.add(j.to);
        }
        return v.touched.every((r) => reached.has(r));
      }),
      { numRuns: 2000 },
    );
  });
});

describe("in-memory executor", () => {
  it("runs Listing 3: grouped, sorted, capped", async () => {
    const res = await run(sankeyIR, { month: "2026-10-01" });
    expect(res.rows.length).toBeGreaterThan(20);
    expect(Object.keys(res.rows[0])).toEqual(["key_accounts.name", "products.name", "value"]);
    for (let i = 1; i < res.rows.length; i++) expect(res.rows[i - 1].value as number).toBeGreaterThanOrEqual(res.rows[i].value as number);
    const capped = await run({ ...sankeyIR, limit: 5 }, { month: "2026-10-01" });
    expect(capped.rows).toHaveLength(5);
    expect(capped.truncated).toBe(true);
  });

  it("derived sales total equals the host's month table total (I3, H7)", async () => {
    for (const month of ["2026-09-01", "2026-10-01"]) {
      const res = await run({ scan: "sales", where: [["month", "=", month]], measures: [{ sum: "value_ron", as: "total" }], limit: 1 });
      expect(res.rows[0].total).toBeCloseTo(monthTableSalesTotal(store, month), 2);
    }
  });

  it("joins are many-to-one: joining never changes the row count", async () => {
    const plain = await run({ scan: "order_lines", select: ["id"], limit: 20_000 });
    const joined = await run({
      scan: "order_lines",
      join: [
        { on: "product_id", to: "products" },
        { on: "key_account_id", to: "key_accounts" },
      ],
      select: ["id", "products.name"],
      limit: 20_000,
    });
    expect(joined.total).toBe(plain.total);
  });

  it("supports {today: n} for relative dates (Flow B)", async () => {
    const res = await run({
      scan: "stock_lots",
      join: [{ on: "product_id", to: "products" }],
      where: [["expiry_date", "<=", { today: 30 }]],
      groupBy: ["products.id", "products.name"],
      measures: [
        { sum: "qty_pieces", as: "pieces" },
        { min: "expiry_date", as: "earliest" },
      ],
      orderBy: [["earliest", "asc"]],
      limit: 100,
    });
    expect(res.rows.length).toBeGreaterThan(0);
    expect(res.rows.every((r) => (r.earliest as string) <= "2026-12-02")).toBe(true);
  });

  it("groups a date by calendar period, after filtering on the raw date", async () => {
    const res = await run({
      scan: "order_lines",
      where: [["delivery_date", ">=", "2026-09-15"]],
      groupBy: ["delivery_date"],
      bucket: { delivery_date: "month" },
      measures: [{ sum: "qty_pieces", as: "pieces" }],
      orderBy: [["delivery_date", "asc"]],
      limit: 50,
    });
    expect(res.rows.length).toBeGreaterThan(1);
    expect(res.rows.every((r) => /^\d{4}-\d{2}-01$/.test(r.delivery_date as string))).toBe(true);
    const all = store.order_lines.filter((l) => l.delivery_date >= "2026-09-15").reduce((a, l) => a + l.qty_pieces, 0);
    expect(res.rows.reduce((a, r) => a + (r.pieces as number), 0)).toBe(all);
  });

  it("validates buckets: only date fields that are output columns", () => {
    const base = { scan: "order_lines", groupBy: ["delivery_date"], measures: [{ count: "*", as: "n" }], limit: 50 };
    expect(validateIR({ ...base, bucket: { delivery_date: "month" } }, m).columns.delivery_date).toMatchObject({ type: "date", bucket: "month" });
    expect(validateIR({ ...base, bucket: { qty_pieces: "month" } }, m).problems[0].message).toMatch(/groupBy or select/);
    expect(validateIR({ ...base, groupBy: ["qty_pieces"], bucket: { qty_pieces: "month" } }, m).problems[0].message).toMatch(/only date fields/);
    expect(validateIR({ ...base, bucket: { delivery_date: "fortnight" } }, m).ok).toBe(false);
  });

  it("filters a measure on its own, so one query can split income from expenses", async () => {
    const ir: IR = {
      scan: "stock_lots",
      measures: [
        { sum: "qty_pieces", as: "all" },
        { sum: "qty_pieces", as: "soon", where: [["expiry_date", "<=", { today: 30 }]] },
        { sum: "qty_pieces", as: "later", where: [["expiry_date", ">", { today: 30 }]] },
        { count: "*", as: "none", where: [["qty_pieces", "<", 0]] },
      ],
      limit: 1,
    };
    expect(validateIR(ir, m).problems).toEqual([]);
    const [row] = (await run(ir)).rows;
    expect((row.soon as number) + (row.later as number)).toBe(row.all);
    expect(row.soon).toBeGreaterThan(0);
    expect(row.none).toBe(0);
    expect(validateIR({ ...ir, measures: [{ count: "*", as: "n", where: [["nope", "=", 1]] }] }, m).problems[0].path).toBe("measures.0.where.0.0");
    expect(validateIR({ ...ir, measures: [{ count: "*", as: "n", where: [["id", "match", ["x"]]] }] }, m).problems[0].message).toMatch(/match is for the query's own where/);
  });

  it("resolves match filters locally, with ambiguity reported, not guessed", async () => {
    const res = await run({ ...sankeyIR, where: [...sankeyIR.where!, ["key_accounts.name", "match", ["metro", "tabac"]]] }, { month: "2026-10-01" });
    expect(new Set(res.rows.map((r) => r["key_accounts.name"]))).toEqual(new Set(["Metro", "TABAC"]));
    expect(res.resolution.map((r) => r.status)).toEqual(["exact", "exact"]);
    const amb = await run({ scan: "products", where: [["name", "match", ["ciocolata"]]], select: ["name"], limit: 50 });
    expect(amb.resolution[0].status).toBe("ambiguous");
    expect(amb.rows).toHaveLength(0);
  });

  it("memoizes on store identity and invalidates on update (I9)", async () => {
    const h = createHostState(seedStore());
    const ex = memoryExecutor(h.get, derivedResources);
    const q: IR = { scan: "campaigns", measures: [{ count: "*", as: "n" }], limit: 1 };
    const a = await ex.run(q, { manifest: m });
    expect(await ex.run(q, { manifest: m })).toBe(a);
    h.update((s) => ({ campaigns: [...s.campaigns, { ...s.campaigns[0], id: "c_2" }] }));
    expect((await ex.run(q, { manifest: m })).rows[0].n).toBe(2);
  });

  it("does not serve a cached {today: n} result on a later day", async () => {
    const ex = memoryExecutor(() => store, derivedResources);
    const q: IR = { scan: "stock_lots", where: [["expiry_date", "<=", { today: 0 }]], measures: [{ count: "*", as: "n" }], limit: 1 };
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2020-01-01T12:00:00Z"));
      const before = (await ex.run(q, { manifest: m })).rows[0].n;
      vi.setSystemTime(new Date("2030-01-01T12:00:00Z"));
      const after = (await ex.run(q, { manifest: m })).rows[0].n;
      expect(after).toBeGreaterThan(before as number);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses undeclared joins even if called without validation", () => {
    expect(() => runIR({ scan: "sales", join: [{ on: "month", to: "products" }], select: ["id"], limit: 1 }, () => [], { manifest: m })).toThrow(/undeclared join/);
  });
});
