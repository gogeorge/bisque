import { describe, expect, it } from "vitest";
import { breakEvenDraft, contract, demoBrain, derivedResources, earlyWarningDraft, seedStore, DEMO_TODAY } from "../../../examples/4caster-fixture/src";
import { contractDiff, defineBisque, toManifest, z } from "@bisquejs/contract";
import { memoryExecutor } from "@bisquejs/ir";
import {
  adjustables,
  checkExpr,
  describeDraft,
  diffDrafts,
  evalExpr,
  evalMetrics,
  isBoard,
  isView,
  migrateDraft,
  runView,
  seriesRows,
  templateDisclosure,
  validateAutomation,
  validateDraft,
  type BoardSpec,
  type Draft,
  type Expr,
  type MetricsSpec,
  type SeriesSpec,
  type Spec,
} from "../src";

const m = toManifest(contract);
const env = (row: Record<string, unknown> = {}, params: Record<string, unknown> = {}) => ({ row, params, today: "2026-11-20" });
const board = (d: unknown) => (d as Draft).body as BoardSpec;

describe("formulas", () => {
  it("compute arithmetic, percentages and day counts", () => {
    expect(evalExpr({ add: [1, 2, { col: "a" }] }, env({ a: 3 }))).toBe(6);
    expect(evalExpr({ sub: [{ col: "a" }, 0.1] }, env({ a: 0.3 }))).toBe(0.2);
    expect(evalExpr({ pct: [{ col: "a" }, { col: "b" }] }, env({ a: 1, b: 3 }))).toBeCloseTo(33.333333, 5);
    expect(evalExpr({ ceil: { div: [1000, 3] } }, env())).toBe(334);
    expect(evalExpr({ ceil: { mul: [0.1, 30] } }, env())).toBe(3);
    expect(evalExpr({ round: 2.5 }, env())).toBe(3);
    expect(evalExpr({ daysSince: "d" }, env({ d: "2026-11-10" }))).toBe(10);
    expect(evalExpr({ daysUntil: "d" }, env({ d: "2026-12-01" }))).toBe(11);
    expect(evalExpr({ param: "p" }, env({}, { p: 4 }))).toBe(4);
  });

  it("give an empty value, never a guess, for missing inputs and division by zero", () => {
    expect(evalExpr({ div: [1, 0] }, env())).toBeNull();
    expect(evalExpr({ pct: [1, { col: "z" }] }, env({ z: 0 }))).toBeNull();
    expect(evalExpr({ add: [1, { col: "missing" }] }, env())).toBeNull();
    expect(evalExpr({ daysSince: "d" }, env({ d: "not a date" }))).toBeNull();
    expect(evalExpr({ positive: -3 }, env())).toBeNull();
    expect(evalExpr({ positive: 3 }, env())).toBe(3);
    // min and max skip empty inputs, as GREATEST does.
    expect(evalExpr({ max: [{ col: "missing" }, 5, 2] }, env())).toBe(5);
    expect(evalExpr({ min: [{ col: "missing" }, { col: "gone" }] }, env())).toBeNull();
    expect(evalExpr({ mul: [1e308, 10] }, env())).toBeNull();
  });

  it("only take number params and number or date columns", () => {
    const scope = { columns: { n: { type: "number" }, s: { type: "string" }, d: { type: "date" } }, params: { k: "number", month: "string" } };
    expect(checkExpr({ add: [{ col: "n" }, { param: "k" }] }, scope, "v")).toEqual([]);
    expect(checkExpr({ col: "s" } as Expr, scope, "v")[0].message).toMatch(/formulas use number columns/);
    expect(checkExpr({ param: "month" } as Expr, scope, "v")[0].message).toMatch(/not a number/);
    expect(checkExpr({ param: "nope" } as Expr, scope, "v")[0].code).toBe("unknown_param");
    expect(checkExpr({ daysUntil: "d" }, scope, "v")).toEqual([]);
  });
});

describe("break-even calculator", () => {
  const b = board(breakEvenDraft);
  const metrics = b.blocks[0].spec as MetricsSpec;
  const series = b.blocks[1].spec as SeriesSpec;
  const run = (params: Record<string, number>) => {
    const values = evalMetrics(metrics, {}, params, DEMO_TODAY);
    const byId = Object.fromEntries(values.map((v) => [v.id, v]));
    const scope = Object.fromEntries(values.map((v) => [v.id, v.value]));
    return { byId, series: seriesRows(series, scope, params, DEMO_TODAY) };
  };

  it("passes the host validator and reads and changes nothing", () => {
    const v = validateDraft(breakEvenDraft, m, { role: "member" });
    expect(v.problems).toEqual([]);
    expect(v.touched).toEqual([]);
    const d = describeDraft(v.draft!, m);
    expect(d.reads).toEqual([]);
    expect(d.changes).toEqual([]);
    expect(d.lines).toContain("Break-even units = fixed costs (RON) ÷ contribution margin / unit (only when above zero), rounded up.");
    expect(d.lines).toContain("Adjustable: Fixed costs (RON).");
  });

  it("computes margin, break-even units and revenue, profit and margin of safety", () => {
    const { byId, series: s } = run({ fixed_costs: 20000, price: 50, variable_cost: 30, expected_units: 1500 });
    expect(byId.margin.value).toBe(20);
    expect(byId.margin_ratio.value).toBe(40);
    expect(byId.be_units.value).toBe(1000);
    expect(byId.be_revenue.value).toBe(50000);
    expect(byId.profit).toEqual({ id: "profit", value: 10000, tone: "good" });
    expect(byId.safety.value).toBeCloseTo(33.333, 2);
    expect(s.mark).toBe(1000);
    expect(s.rows).toHaveLength(41);
    expect(s.rows[0]).toEqual({ x: 0, revenue: 0, total_cost: 20000 });
    // Revenue crosses total cost at the break-even volume.
    const before = s.rows.filter((r) => (r.x as number) < 1000);
    const after = s.rows.filter((r) => (r.x as number) > 1000);
    expect(before.every((r) => (r.revenue as number) < (r.total_cost as number))).toBe(true);
    expect(after.every((r) => (r.revenue as number) > (r.total_cost as number))).toBe(true);
  });

  it("rounds break-even units up and recomputes as inputs change", () => {
    const { byId } = run({ fixed_costs: 1000, price: 10, variable_cost: 7, expected_units: 100 });
    expect(byId.be_units.value).toBe(334);
    expect(byId.profit).toMatchObject({ value: -700, tone: "bad" });
    expect(byId.safety).toMatchObject({ tone: "bad" });
  });

  it("has no break-even point when each unit loses money", () => {
    const { byId, series: s } = run({ fixed_costs: 20000, price: 25, variable_cost: 30, expected_units: 1500 });
    expect(byId.margin).toMatchObject({ value: -5, tone: "bad" });
    expect(byId.be_units.value).toBeNull();
    expect(byId.be_revenue.value).toBeNull();
    expect(s.mark).toBeNull();
    expect(s.rows).toHaveLength(41);
  });

  it("refuses number inputs whose default is out of range", () => {
    const d = structuredClone(breakEvenDraft) as unknown as Draft;
    Object.assign(board(d).params!.price, { default: -1 });
    expect(validateDraft(d, m, { role: "member" }).problems[0].message).toMatch(/default between them/);
  });

  it("refuses a metric that uses a later metric, and a series line named x", () => {
    const d = structuredClone(breakEvenDraft) as unknown as Draft;
    const ms = board(d).blocks[0].spec as MetricsSpec;
    ms.items[0].value = { col: "profit" };
    expect(validateDraft(d, m, { role: "member" }).problems[0].message).toMatch(/"profit" is not a column here/);
    const e = structuredClone(breakEvenDraft) as unknown as Draft;
    (board(e).blocks[1].spec as SeriesSpec).lines[0].id = "x";
    expect(validateDraft(e, m, { role: "member" }).problems[0].message).toMatch(/lines need their own ids/);
  });
});

describe("a board that names what the host cannot show", () => {
  it("validates, runs each card on 4caster's data and lists the gaps in the host's words", async () => {
    const v = validateDraft(earlyWarningDraft, m, { role: "member" });
    expect(v.problems).toEqual([]);
    const d = describeDraft(v.draft!, m);
    expect(d.gaps.map((g) => g.why)).toEqual(Array(5).fill("the app does not share this data with Bisque"));
    expect(d.lines.filter((l) => l.startsWith("Not included:"))).toHaveLength(5);
    const store = seedStore();
    const exec = memoryExecutor(() => store, derivedResources);
    const b = v.draft!.body as BoardSpec;
    for (const [i, block] of b.blocks.entries()) {
      if (!isView(block.spec)) continue;
      const res = await runView(block.spec as Spec, exec, { manifest: m, params: {}, today: DEMO_TODAY, columns: v.blocks![i].columns });
      expect(res.rows.length).toBeGreaterThan(0);
    }
  });

  it("migrates every card's fields on a rename", () => {
    const next = toManifest(
      defineBisque({
        ...contract,
        resources: {
          ...contract.resources,
          sales: {
            ...contract.resources.sales,
            fields: (({ value_ron, ...r }) => ({ ...r, value: z.number().meta({ renamedFrom: "value_ron" }) }))(contract.resources.sales.fields),
          },
        },
      }),
    );
    const migrated = migrateDraft(earlyWarningDraft as unknown as Draft, contractDiff(m, next).renames)!;
    const cards = (migrated.body as BoardSpec).blocks.map((x) => x.spec as Spec);
    expect(cards[0].data.measures).toEqual([{ sum: "value", as: "value" }]);
    expect(cards[1].data.measures).toEqual([{ sum: "value", as: "value" }]);
    expect(validateDraft(migrated, next, { role: "member" }).problems).toEqual([]);
  });

  it("diffs card by card and has no one-click adjustments", () => {
    const a = earlyWarningDraft as unknown as Draft;
    const b = structuredClone(a);
    const bb = b.body as BoardSpec;
    bb.blocks = bb.blocks.slice(0, 2);
    bb.gaps = bb.gaps!.slice(1);
    (bb.blocks[0].spec as Spec).data.limit = 12;
    const diff = diffDrafts(a, b, m);
    expect(diff).toContain("Cards: 3 → 2");
    expect(diff).toContain("Card 1: Rows: at most 24 → 12");
    expect(diff).toContain("Card 3: − Lots expiring within 30 days");
    expect(diff).toContain("Not included: − Overdue customer invoices");
    expect(adjustables(a, m)).toEqual([]);
  });

  it("lists gap and card text in a template's disclosure", () => {
    const disc = templateDisclosure(earlyWarningDraft as unknown as Draft);
    expect(disc.text).toContain("Overdue customer invoices");
    expect(disc.text).toContain("Sales by key account");
  });
});

describe("the scripted stand-in answers both requests with a board", () => {
  const ask = (prompt: string) =>
    demoBrain([{ role: "user", content: [{ type: "text", text: `Context: ${JSON.stringify({ slot: "nav.primary", automations: "on" })}\nUser: ${prompt}` }] }]);

  it("break-even calculator", () => {
    const turn = ask(
      "Create an interactive Break-Even Calculator that allows business owners to adjust fixed costs, selling prices and variable costs to determine profitability. The tool should display contribution margins, break-even units, break-even revenue and estimated profits through KPI cards and an interactive revenue-versus-cost chart. All results should update automatically as inputs change, allowing users to test different financial scenarios without affecting their existing financial records",
    );
    expect("tool" in turn && turn.tool).toBe("propose_spec");
    const draft = (turn as { input: { draft: unknown } }).input.draft;
    const v = validateDraft(draft, m, { role: "member" });
    expect(v.problems).toEqual([]);
    expect(isBoard(v.draft!.body)).toBe(true);
  });

  it("CFO early warning", () => {
    const turn = ask(
      "Create a CFO Early Warning System using Pronia’s existing workspace data to help business owners monitor financial health and identify potential risks. The page should include overdue customer invoices, upcoming supplier payments, monthly revenue and net income comparisons, monthly net profit margins, current cash balances and outstanding receivables. Present these insights through KPI cards, tables and charts on a single page, highlighting overdue payments and negative financial performance. Clearly explain any unsupported features rather than omitting them. The tool should provide financial visibility without modifying any existing financial records.",
    );
    expect("tool" in turn && turn.tool).toBe("propose_spec");
    const v = validateDraft((turn as { input: { draft: unknown } }).input.draft, m, { role: "member" });
    expect(v.problems).toEqual([]);
    expect(describeDraft(v.draft!, m).gaps).toHaveLength(5);
  });

  it("email me this page every Monday", () => {
    const turn = ask("Email me the early warning page every Monday");
    expect("tool" in turn && turn.tool).toBe("propose_automation");
    const a = (turn as { input: { automation: unknown } }).input.automation;
    const v = validateAutomation(a, m, { role: "member" });
    expect(v.problems).toEqual([]);
    expect(v.automation!.sections!.length).toBeGreaterThan(0);
    expect(v.automation!.schedule).toEqual({ every: "week", on: "mon" });
  });

  it("sales trends, from general parts and the host's rows only", async () => {
    const turn = ask("Show sales trends month over month with a running total, the top products, and a forecast");
    expect("tool" in turn && turn.tool).toBe("propose_spec");
    const v = validateDraft((turn as { input: { draft: unknown } }).input.draft, m, { role: "member" });
    expect(v.problems).toEqual([]);
    const body = board(v.draft!);
    const store = seedStore();
    const exec = memoryExecutor(() => store, derivedResources);
    const run = async (i: number, params: Record<string, unknown> = { product: null }) =>
      (await runView({ ...(body.blocks[i].spec as Spec), params: body.params } as Spec, exec, { manifest: m, params, today: DEMO_TODAY, columns: v.blocks![i].columns })).rows;
    const months = await run(0);
    let total = 0;
    months.forEach((r, i) => {
      total += r.value as number;
      expect(r.running).toBeCloseTo(total, 6);
      expect(r.prev).toBe(i ? months[i - 1].value : null);
    });
    const pie = await run(1);
    expect(pie).toHaveLength(6);
    expect(pie[5]["products.name"]).toBe("Other products");
    const all = await run(2);
    const one = await run(2, { product: pie[0]["products.name"] });
    const sum = (rows: Record<string, unknown>[]) => rows.reduce((a, r) => a + (r.value as number), 0);
    expect(sum(one)).toBeCloseTo(pie[0].value as number, 6);
    expect(sum(one)).toBeLessThan(sum(all));
    expect(all.reduce((a, r) => a + (r.share as number), 0)).toBeCloseTo(100, 6);
    const line = await run(3);
    expect(line.filter((r) => r.projected === 1)).toHaveLength(3);
  });
});
