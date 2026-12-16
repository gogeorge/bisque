import { describe, expect, it } from "vitest";
import { toManifest } from "@bisquejs/contract";
import { memoryExecutor, type Row } from "@bisquejs/ir";
import {
  describeDraft,
  forecastSeries,
  migrateDraft,
  evalMetrics,
  isBoard,
  runMetricFrom,
  runView,
  templateDisclosure,
  toneOf,
  validateDraft,
  type Draft,
  type MetricsSpec,
  type Spec,
} from "@bisquejs/spec";
import { analysisDraft, financeContract, seedFinance, FINANCE_TODAY } from "../src";

const m = toManifest(financeContract);
const store = seedFinance();
const exec = memoryExecutor(() => store);
const draft = analysisDraft as unknown as Draft;
type Board = Extract<Draft["body"], { component: "board" }>;
const clone = (): Draft & { body: Board } => structuredClone(draft) as never;
const problems = (d: unknown) => validateDraft(d, m, { role: "member" }).problems;
const noParams = { period: { from: null, to: null }, q: "", customer: null };

async function runBlock(i: number, params: Record<string, unknown> = noParams) {
  const v = validateDraft(draft, m, { role: "member" });
  if (!v.draft || !isBoard(v.draft.body)) throw new Error("not a board");
  const spec = v.draft.body.blocks[i].spec as Spec;
  const rows = (await runView({ ...spec, params: v.draft.body.params } as Spec, exec, { manifest: m, params, today: FINANCE_TODAY, columns: v.blocks![i].columns })).rows;
  return { spec, rows };
}

const days = (from: string, to: string) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
const live = store.invoices.filter((i) => i.status !== "void");
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const byMonth = (rows: { issued_on: string; amount: number }[]) => {
  const out = new Map<string, number>();
  for (const r of rows) out.set(`${r.issued_on.slice(0, 7)}-01`, (out.get(`${r.issued_on.slice(0, 7)}-01`) ?? 0) + r.amount);
  return [...out.entries()].sort(([a], [b]) => a.localeCompare(b));
};
const nameOf = (id: string) => store.customers.find((c) => c.id === id)!.name;

describe("a finance analysis built from general parts", () => {
  it("passes the host validator, reads what it declares and changes nothing", () => {
    const v = validateDraft(draft, m, { role: "member" });
    expect(v.problems).toEqual([]);
    expect(v.touched.sort()).toEqual(["bank_accounts", "bills", "customers", "invoices"]);
    const d = describeDraft(v.draft!, m);
    expect(d.changes).toEqual([]);
    expect(d.lines[0]).toBe("A page of 10 cards in 3 tabs: Trends, Customers, Cash.");
    expect(d.lines).toContain("Computed: 3-month average = average of revenue over the last 3 rows by month of issue date.");
    expect(d.lines).toContain("Shows the first 3; the rest are added up as “Other customers”.");
    expect(d.lines).toContain("Only customers whose sum of amount is above 10000.");
    expect(d.lines).toContain(
      "Adds 3 forecast periods of revenue, with whichever of a straight line, a damped trend or a trend with a repeating pattern best predicted the latest periods when they were held back, with the range it should fall in 80% of the time (a projection, not data).",
    );
    expect(d.lines).toContain("Click an item to filter by its customer; click it again to clear.");
    expect(d.lines.some((l) => l.startsWith("Labelled: age is “over 60 days” when days overdue is above 60;"))).toBe(true);
  });

  it("computes moving averages, change on the month before and a year-to-date running total", async () => {
    const want = byMonth(live);
    const { rows: line } = await runBlock(0);
    expect(line.map((r) => r.revenue)).toEqual(want.map(([, v]) => v));
    expect(line[0].avg_3m).toBeNull();
    expect(line[1].avg_3m).toBeNull();
    expect(line[2].avg_3m).toBeCloseTo((want[0][1] + want[1][1] + want[2][1]) / 3, 6);
    const { spec, rows } = await runBlock(1);
    expect(rows[0].prev_revenue).toBeNull();
    expect(rows[0].change).toBeNull();
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i].prev_revenue).toBe(want[i - 1][1]);
      expect(rows[i].change).toBeCloseTo(((want[i][1] - want[i - 1][1]) / want[i - 1][1]) * 100, 6);
    }
    let running = 0;
    rows.forEach((r, i) => {
      running += want[i][1];
      expect(r.ytd).toBe(running);
    });
    // `when` highlights read computed columns: the loss month is a problem.
    const loss = rows.find((r) => (r.net_income as number) < 0)!;
    expect(toneOf(loss, spec.highlight, {}, FINANCE_TODAY)).toBe("bad");
  });

  it("folds customers after the top 3 into one slice that keeps the total", async () => {
    const { rows } = await runBlock(2);
    expect(rows).toHaveLength(4);
    expect(rows[3]["customers.name"]).toBe("Other customers");
    expect(sum(rows.map((r) => r.revenue as number))).toBe(sum(live.map((i) => i.amount)));
    expect((rows[0].revenue as number) >= (rows[1].revenue as number)).toBe(true);
  });

  it("shades a customer × month grid", async () => {
    const { rows } = await runBlock(3);
    const cells = new Set(live.map((i) => `${nameOf(i.customer_id)}|${i.issued_on.slice(0, 7)}`));
    expect(rows).toHaveLength(cells.size);
  });

  it("searches, filters by a date range and a clicked customer, and leaves empty inputs out", async () => {
    const sent = store.invoices.filter((i) => i.status === "sent");
    expect((await runBlock(4)).rows).toHaveLength(sent.length);
    // Text search is case-insensitive, over either column (an OR group).
    const birch = (await runBlock(4, { ...noParams, q: "birch" })).rows;
    expect(birch.length).toBeGreaterThan(0);
    expect(birch.every((r) => r["customers.name"] === "Birch Retail")).toBe(true);
    const one = (await runBlock(4, { ...noParams, q: sent[0].number.toLowerCase() })).rows;
    expect(one.map((r) => r.id)).toEqual([sent[0].id]);
    // A range with one open end.
    const since = (await runBlock(4, { ...noParams, period: { from: "2026-10-01", to: null } })).rows;
    expect(since.map((r) => r.id).sort()).toEqual(
      sent
        .filter((i) => i.issued_on >= "2026-10-01")
        .map((i) => i.id)
        .sort(),
    );
    // A clicked customer.
    const picked = (await runBlock(4, { ...noParams, customer: "Cedar Foods" })).rows;
    expect(picked.map((r) => r.id).sort()).toEqual(
      sent
        .filter((i) => nameOf(i.customer_id) === "Cedar Foods")
        .map((i) => i.id)
        .sort(),
    );
  });

  it("labels unpaid invoices by age and ranks them by size", async () => {
    const { spec, rows } = await runBlock(4);
    for (const r of rows) {
      const d = days(r.due_on as string, FINANCE_TODAY);
      expect(r.days_overdue).toBe(d);
      expect(r.age).toBe(d > 60 ? "over 60 days" : d > 30 ? "31–60 days" : d > 0 ? "1–30 days" : "not due");
      expect(toneOf(r, spec.highlight, {}, FINANCE_TODAY)).toBe(d > 60 ? "bad" : undefined);
    }
    const sorted = [...rows].sort((a, b) => (b.outstanding as number) - (a.outstanding as number));
    expect(sorted[0].size_rank).toBe(1);
    expect(sorted[sorted.length - 1].size_rank).toBeGreaterThan(1);
  });

  it("keeps only groups over a threshold (HAVING) and computes medians", async () => {
    const { rows } = await runBlock(5);
    const totals = new Map<string, number[]>();
    for (const i of live) totals.set(nameOf(i.customer_id), [...(totals.get(nameOf(i.customer_id)) ?? []), i.amount]);
    const over = [...totals.entries()].filter(([, xs]) => sum(xs) > 10000);
    expect(rows.map((r) => r["customers.name"]).sort()).toEqual(over.map(([n]) => n).sort());
    for (const r of rows) {
      const xs = [...totals.get(r["customers.name"] as string)!].sort((a, b) => a - b);
      const mid = (xs.length - 1) / 2;
      expect(r.median_invoice).toBeCloseTo((xs[Math.floor(mid)] + xs[Math.ceil(mid)]) / 2, 6);
    }
  });

  it("computes cash runway from numbers read from the data", async () => {
    const spec = (analysisDraft.body.blocks[6].spec as unknown as MetricsSpec).items;
    const fromData: Record<string, number | null> = {};
    for (const it of spec) if (it.from) fromData[it.id] = await runMetricFrom(it.from, exec, { manifest: m, params: {}, today: FINANCE_TODAY });
    const cash = sum(store.bank_accounts.map((a) => a.balance));
    const months = new Map<string, number>();
    for (const b of store.bills) months.set(b.issued_on.slice(0, 7), (months.get(b.issued_on.slice(0, 7)) ?? 0) + b.amount);
    const burn = sum([...months.values()]) / months.size;
    expect(fromData.cash).toBe(cash);
    expect(fromData.burn).toBeCloseTo(burn, 6);
    const values = Object.fromEntries(evalMetrics(analysisDraft.body.blocks[6].spec as unknown as MetricsSpec, {}, {}, FINANCE_TODAY, fromData).map((x) => [x.id, x]));
    expect(values.runway.value).toBeCloseTo(cash / burn, 6);
    expect(values.runway.tone).toBe(cash / burn < 3 ? "bad" : cash / burn < 6 ? "warn" : undefined);
  });

  it("bridges net income month by month and forecasts revenue as a marked projection", async () => {
    const { rows: steps } = await runBlock(7);
    expect(steps).toHaveLength(6);
    expect(steps.some((r) => (r.net_income as number) < 0)).toBe(true);
    const { rows } = await runBlock(8);
    const actual = rows.filter((r) => !r.forecast);
    const ahead = rows.filter((r) => r.forecast === 1);
    expect(actual).toHaveLength(6);
    expect(ahead.map((r) => r.issued_on)).toEqual(["2026-12-01", "2027-01-01", "2027-02-01"]);
    // Six months are too few for a yearly pattern: the forecast is a line or a trend, each with a range that widens.
    const fit = forecastSeries(
      actual.map((r) => r.revenue as number),
      { periods: 3, season: 12, range: 80 },
    )!;
    expect(fit.method).not.toBe("seasonal");
    expect(ahead.map((r) => r.revenue)).toEqual(fit.points.map((p) => p.value));
    for (const r of ahead) expect((r.revenue_low as number) <= (r.revenue as number) && (r.revenue as number) <= (r.revenue_high as number)).toBe(true);
    const width = ahead.map((r) => (r.revenue_high as number) - (r.revenue_low as number));
    expect(width[2]).toBeGreaterThan(width[0]);
    expect(actual.every((r) => r.revenue_low === null)).toBe(true);
  });

  it("shows the share collected on a gauge", async () => {
    const { rows } = await runBlock(9);
    expect(rows[0].collected).toBeCloseTo((sum(live.map((i) => i.paid_amount)) / sum(live.map((i) => i.amount))) * 100, 6);
  });

  it("shares labels and literals in a template, never what a viewer types or clicks", () => {
    const pub = templateDisclosure(draft);
    expect(pub.text).toContain("over 60 days");
    expect(pub.values).toContain("sent");
    // Params hold no values: a search, a range and a click start empty.
    expect(pub.values.some((x) => /birch|cedar/i.test(x))).toBe(false);
  });
});

describe("what the host validator refuses in the new parts", () => {
  const view = (d: Draft & { body: Board }, i: number) => d.body.blocks[i].spec as Record<string, any>;

  it("checks tabs: indexes, empty tabs and cards per tab", () => {
    let d = clone();
    d.body.blocks[0].tab = 5 as never;
    expect(problems(d).some((p) => p.path === "body.blocks.0.tab")).toBe(true);
    d = clone();
    d.body.blocks.forEach((b) => ((b as { tab?: number }).tab = 0));
    expect(problems(d).some((p) => p.message === "tab 2 has no cards")).toBe(true);
    d = clone();
    const extra = Array.from({ length: 7 }, () => structuredClone(d.body.blocks[0]));
    d.body.blocks = [...d.body.blocks, ...extra] as never;
    expect(problems(d).some((p) => /tab 1 has at most 8 cards|tab 1 may run at most/.test(p.message))).toBe(true);
  });

  it("refuses text search on numbers, empty-able params inside lists and unknown params", () => {
    let d = clone();
    view(d, 4).data.where[4].any[0] = ["amount", "contains", { param: "q", optional: true }];
    expect(problems(d).length).toBeGreaterThan(0);
    d = clone();
    view(d, 4).data.where[3] = ["customers.name", "in", [{ param: "customer", optional: true }]];
    expect(problems(d).length).toBeGreaterThan(0);
    d = clone();
    view(d, 4).data.where[1] = ["issued_on", ">=", { param: "nope", part: "from", optional: true }];
    expect(problems(d).some((p) => p.code === "unknown_param")).toBe(true);
  });

  it("refuses HAVING without grouping and on columns the query does not return", () => {
    let d = clone();
    view(d, 5).data.having = [["nope", ">", 1]];
    expect(problems(d).length).toBeGreaterThan(0);
    // On a plain list of rows, conditions belong in where.
    d = clone();
    view(d, 4).data.having = [["amount", ">", 1]];
    expect(problems(d).some((p) => p.message.includes("having filters grouped results"))).toBe(true);
  });

  it("allows HAVING on a grand total: a threshold that gives one row or none", async () => {
    const ir = { scan: "invoices", where: [["status", "=", "sent"]], measures: [{ sum: "amount", as: "billed" }], having: [["billed", ">", 1_000_000]], limit: 1 } as const;
    const v = validateDraft(
      { ...clone(), body: { component: "kpi", title: { en: "Billed" }, data: ir, encode: { value: "billed" } }, manifest: { reads: ["invoices"], acts: [] } } as never,
      m,
      { role: "member" },
    );
    expect(v.problems).toEqual([]);
    const r = await exec.run(ir as never, { manifest: m, today: FINANCE_TODAY });
    expect(r.rows).toEqual([]);
    const low = await exec.run({ ...ir, having: [["billed", ">", 1]] } as never, { manifest: m, today: FINANCE_TODAY });
    expect(low.rows).toHaveLength(1);
  });

  it("refuses clicks that set something other than a declared filter param", () => {
    let d = clone();
    view(d, 2).onClick = { set: "nope", value: { field: "customers.name" } };
    expect(problems(d).some((p) => p.code === "unknown_param")).toBe(true);
    d = clone();
    view(d, 2).onClick = { set: "period", value: { field: "customers.name" } };
    expect(problems(d).some((p) => p.path.endsWith("onClick.set"))).toBe(true);
  });

  it("checks window columns, labels and steps against the columns they read", () => {
    let d = clone();
    view(d, 0).derive[0].window.of = "nope";
    expect(problems(d).length).toBeGreaterThan(0);
    d = clone();
    view(d, 4).derive[2].cases[0].when = [["nope", ">", 60]];
    expect(problems(d).length).toBeGreaterThan(0);
    d = clone();
    view(d, 8).steps[0].forecast.cols = ["nope"];
    expect(problems(d).length).toBeGreaterThan(0);
    d = clone();
    view(d, 2).steps = Array.from({ length: 7 }, () => ({ sort: [["revenue", "desc"]] }));
    expect(problems(d).length).toBeGreaterThan(0);
  });

  it("validates a metric's query like a view's: reads must be declared", () => {
    const d = clone();
    view(d, 6).items[0].from.data = { scan: "suppliers", measures: [{ count: "*", as: "cash" }], limit: 1 };
    expect(problems(d).length).toBeGreaterThan(0);
  });

  it("refuses markup and links in labels as it does everywhere", () => {
    const d = clone();
    view(d, 4).derive[2].cases[0].then = { en: "<img src=x onerror=alert(1)>" };
    expect(problems(d).length).toBeGreaterThan(0);
  });
});

describe("rows stay with the host", () => {
  it("runs every card through the host's executor, reading only declared resources", async () => {
    const seen = new Set<string>();
    const watched = new Proxy(store, {
      get(t, k) {
        if (typeof k === "string") seen.add(k);
        return t[k as keyof typeof t];
      },
    });
    const spy = memoryExecutor(() => watched);
    const v = validateDraft(draft, m, { role: "member" });
    const body = v.draft!.body as Board;
    for (const [i, b] of body.blocks.entries()) {
      if (b.spec.component === "metrics" || b.spec.component === "series") continue;
      const rows: Row[] = (
        await runView({ ...(b.spec as Spec), params: body.params } as Spec, spy, { manifest: m, params: noParams, today: FINANCE_TODAY, columns: v.blocks![i].columns })
      ).rows;
      expect(rows.length).toBeGreaterThan(0);
    }
    for (const r of seen) if (r in store) expect(["invoices", "customers", "bills", "bank_accounts"]).toContain(r);
  });
});

describe("the other new chart kinds", () => {
  const one = (body: Record<string, unknown>) => ({ kind: "spec", body, manifest: { reads: ["invoices"], acts: [] }, placement: { slot: "dashboard.main" } });

  it("plots two numbers per row and stages with what is left", async () => {
    const scatter = one({
      component: "scatter",
      title: t("Invoice size against amount paid"),
      data: { scan: "invoices", where: [notVoid], select: ["number", "amount", "paid_amount"], limit: 100 },
      encode: { x: "amount", y: "paid_amount", label: "number", format: "money" },
    });
    expect(problems(scatter)).toEqual([]);
    expect(describeDraft(validateDraft(scatter, m, { role: "member" }).draft!, m).lines[0]).toContain("paid against amount, one point per invoice");
    const funnel = one({
      component: "funnel",
      title: t("Invoices by status"),
      data: { scan: "invoices", groupBy: ["status"], measures: [{ count: "*", as: "n" }], orderBy: [["n", "desc"]], limit: 10 },
      encode: { stage: "status", value: "n" },
    });
    expect(problems(funnel)).toEqual([]);
    // Encodings must name columns of the right kind.
    expect(problems({ ...scatter, body: { ...scatter.body, encode: { x: "number", y: "paid_amount" } } }).length).toBeGreaterThan(0);
    expect(problems({ ...funnel, body: { ...funnel.body, encode: { stage: "status", value: "nope" } } }).length).toBeGreaterThan(0);
  });

  it("follows renamed fields into conditions, window columns and steps", () => {
    const d = migrateDraft(draft, { invoices: { amount: "total", issued_on: "issued_at" }, bills: { amount: "total", issued_on: "issued_at" } })!;
    const json = JSON.stringify(d);
    expect(json).not.toContain('"amount"');
    expect(json).toContain('"sum":"total"');
    expect(json).toContain('"percentile":"total"');
    expect(json).toContain('"along":"issued_at"');
    // Output column names are the draft's own and stay.
    expect(json).toContain('"of":"revenue"');
  });
});

const t = (en: string) => ({ en });
const notVoid = ["status", "!=", "void"];
