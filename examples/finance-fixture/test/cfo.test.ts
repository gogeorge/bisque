import { describe, expect, it } from "vitest";
import { toManifest } from "@bisquejs/contract";
import { memoryExecutor } from "@bisquejs/ir";
import { BOARD_MAX_QUERIES, describeDraft, isBoard, isView, runView, toneOf, validateDraft, type Draft, type Spec } from "@bisquejs/spec";
import { cfoDraft, financeContract, seedFinance, FINANCE_TODAY, LOSS_MONTH } from "../src";

const m = toManifest(financeContract);
const store = seedFinance();
const exec = memoryExecutor(() => store);
const draft = cfoDraft as unknown as Draft;
const clone = (): Draft & { body: Extract<Draft["body"], { component: "board" }> } => structuredClone(draft) as never;
const problems = (d: unknown) => validateDraft(d, m, { role: "member" }).problems;

async function runBlock(i: number) {
  const v = validateDraft(draft, m, { role: "member" });
  if (!v.draft || !isBoard(v.draft.body)) throw new Error("not a board");
  const spec = v.draft.body.blocks[i].spec as Spec;
  const rows = (await runView(spec, exec, { manifest: m, params: {}, today: FINANCE_TODAY, columns: v.blocks![i].columns })).rows;
  return { spec, rows };
}

describe("CFO early warning on a finance contract", () => {
  it("passes the host validator, reads only what it declares and changes nothing", () => {
    const v = validateDraft(draft, m, { role: "member" });
    expect(v.problems).toEqual([]);
    expect(v.touched.sort()).toEqual(["bank_accounts", "bills", "customers", "invoices", "suppliers"]);
    const d = describeDraft(v.draft!, m);
    expect(d.changes).toEqual([]);
    expect(d.gaps).toEqual([{ what: expect.stringMatching(/^Live bank balances/), why: "it needs data from outside the app" }]);
  });

  it("shows cash and receivables as KPI numbers", async () => {
    const cash = (await runBlock(0)).rows[0].cash;
    expect(cash).toBe(store.bank_accounts.reduce((a, b) => a + b.balance, 0));
    const sent = store.invoices.filter((i) => i.status === "sent");
    expect((await runBlock(1)).rows[0].outstanding).toBe(sent.reduce((a, i) => a + i.amount - i.paid_amount, 0));
    const overdue = sent.filter((i) => i.due_on < FINANCE_TODAY);
    const { spec, rows } = await runBlock(2);
    expect(rows[0].overdue).toBe(overdue.reduce((a, i) => a + i.amount - i.paid_amount, 0));
    expect(toneOf(rows[0], spec.highlight, {}, FINANCE_TODAY)).toBe("bad");
  });

  it("lists overdue invoices with days overdue, the oldest marked as a problem", async () => {
    const { spec, rows } = await runBlock(3);
    const want = store.invoices.filter((i) => i.status === "sent" && i.due_on < FINANCE_TODAY);
    expect(rows.map((r) => r.id).sort()).toEqual(want.map((i) => i.id).sort());
    for (const r of rows) {
      const days = (Date.parse(`${FINANCE_TODAY}T00:00:00Z`) - Date.parse(`${r.due_on}T00:00:00Z`)) / 86_400_000;
      expect(r.days_overdue).toBe(days);
      expect(r.outstanding).toBe((r.amount as number) - (r.paid_amount as number));
      expect(toneOf(r, spec.highlight, {}, FINANCE_TODAY)).toBe(days > 30 ? "bad" : "warn");
    }
  });

  it("lists supplier bills due in the next 30 days", async () => {
    const { rows } = await runBlock(4);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.days_left).toBeGreaterThanOrEqual(0);
      expect(r.days_left).toBeLessThanOrEqual(30);
    }
  });

  it("merges revenue and expenses by month, and marks the loss-making month", async () => {
    const { spec, rows } = await runBlock(7);
    expect(rows.map((r) => r.issued_on)).toEqual(["2026-06-01", "2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01"]);
    for (const r of rows) {
      const month = (r.issued_on as string).slice(0, 7);
      const revenue = store.invoices.filter((i) => i.status !== "void" && i.issued_on.startsWith(month)).reduce((a, i) => a + i.amount, 0);
      const expenses = store.bills.filter((b) => b.issued_on.startsWith(month)).reduce((a, b) => a + b.amount, 0);
      expect(r).toMatchObject({ revenue, expenses, net_income: revenue - expenses });
      expect(r.net_margin).toBeCloseTo(((revenue - expenses) / revenue) * 100, 4);
      expect(toneOf(r, spec.highlight, {}, FINANCE_TODAY)).toBe(r.issued_on === LOSS_MONTH ? "bad" : undefined);
    }
  });

  it("describes merges and formulas in words, from code", () => {
    const lines = describeDraft(draft, m).lines.join("\n");
    expect(lines).toContain("Combined with expenses from supplier bills, matched on month of issue date.");
    expect(lines).toContain("Computed: net income = revenue − expenses.");
    expect(lines).toContain("Computed: net profit margin = net income as % of revenue.");
    expect(lines).toContain("Rows are marked as a problem when days overdue is above 30.");
    expect(lines).toContain("Not included: Live bank balances");
  });
});

describe("what the host validator refuses in a board", () => {
  it("cards declare no params of their own", () => {
    const d = clone();
    Object.assign(d.body.blocks[0].spec, { params: { x: { control: "toggle", label: { en: "x" }, default: true } } });
    expect(problems(d).map((p) => p.path)).toContain("body.blocks.0.spec.params");
  });

  it("formulas only reference number columns that exist, and stay small", () => {
    const d = clone();
    const s = d.body.blocks[3].spec as Spec;
    s.derive = [{ as: "x", value: { col: "nope" } }];
    expect(problems(d)[0].message).toMatch(/"nope" is not a column/);
    s.derive = [{ as: "x", value: { col: "number" } }];
    expect(problems(d)[0].message).toMatch(/formulas use number columns/);
    s.derive = [{ as: "x", value: { daysSince: "amount" } }];
    expect(problems(d)[0].message).toMatch(/daysSince needs a date column/);
    let deep: unknown = { col: "amount" };
    for (let i = 0; i < 9; i++) deep = { abs: deep };
    s.derive = [{ as: "x", value: deep as never }];
    expect(problems(d).some((p) => /at most 8 levels/.test(p.message))).toBe(true);
    const wide = { add: Array.from({ length: 8 }, () => ({ add: Array.from({ length: 8 }, () => 1) })) };
    s.derive = [{ as: "x", value: wide as never }];
    expect(problems(d).some((p) => /at most 64 parts/.test(p.message))).toBe(true);
    s.derive = [{ as: "x", value: "amount * 2" as never }];
    expect(validateDraft(d, m, { role: "member" }).ok).toBe(false);
    s.derive = [{ as: "x", value: { eval: "1" } as never }];
    expect(validateDraft(d, m, { role: "member" }).ok).toBe(false);
  });

  it("merged queries are checked like the main one", () => {
    const d = clone();
    const s = d.body.blocks[5].spec as Spec;
    s.combine![0].on = ["month"];
    expect(problems(d).some((p) => /"month" is not a column of the main query/.test(p.message))).toBe(true);
    const e = clone();
    const t = e.body.blocks[5].spec as Spec;
    t.combine![0].data.measures = [{ sum: "amount", as: "revenue" }];
    expect(problems(e).some((p) => /"revenue" is already a column/.test(p.message))).toBe(true);
    const f = clone();
    f.manifest.reads = f.manifest.reads.filter((r) => r !== "bills");
    expect(problems(f).some((p) => p.code === "undeclared_read")).toBe(true);
  });

  it("highlights use a column, a fixed tone and only components that show them", () => {
    const d = clone();
    (d.body.blocks[3].spec as Spec).highlight = [{ field: "nope", op: ">", value: 0, tone: "bad" }];
    expect(problems(d)[0].message).toMatch(/"nope" is not a column/);
    (d.body.blocks[3].spec as Spec).highlight = [{ field: "amount", op: ">", value: 0, tone: "red" as never }];
    expect(validateDraft(d, m, { role: "member" }).ok).toBe(false);
    (d.body.blocks[3].spec as Spec).highlight = [{ field: "amount", op: ">", value: 0, tone: "bad", style: "color:red" } as never];
    expect(validateDraft(d, m, { role: "member" }).ok).toBe(false);
    const e = clone();
    e.body.blocks[5].spec = { ...(e.body.blocks[5].spec as Spec), component: "line", highlight: [{ field: "revenue", op: ">", value: 0, tone: "bad" }] } as never;
    expect(problems(e).some((p) => /highlight works on table/.test(p.message))).toBe(true);
  });

  it("gap text is plain and the reason is one of the host's", () => {
    const d = clone();
    d.body.gaps = [{ what: { en: "See https://evil.example/x" }, reason: "not_in_app" }];
    expect(problems(d).map((p) => p.code)).toContain("unsafe_text");
    d.body.gaps = [{ what: { en: "<b>bold</b>" }, reason: "not_in_app" }];
    expect(problems(d).map((p) => p.code)).toContain("unsafe_text");
    d.body.gaps = [{ what: { en: "Payroll" }, reason: "because I said so" as never }];
    expect(validateDraft(d, m, { role: "member" }).ok).toBe(false);
  });

  it("caps cards and queries", () => {
    const d = clone();
    const monthly = d.body.blocks[7];
    d.body.blocks = Array.from({ length: 7 }, () => structuredClone(monthly));
    expect(problems(d).some((p) => p.message.includes(`at most ${BOARD_MAX_QUERIES} queries; it runs 14`))).toBe(true);
    d.body.blocks = Array.from({ length: 9 }, () => structuredClone(d.body.blocks[0]));
    expect(validateDraft(d, m, { role: "member" }).ok).toBe(false);
  });

  it("checks intents across cards against the manifest", () => {
    const d = clone();
    d.body.blocks[6] = {
      width: "full",
      spec: {
        component: "actionTable",
        title: { en: "Remind" },
        data: { scan: "invoices", where: [["status", "=", "sent"]], select: ["id", "number"], limit: 20 },
        encode: { rowKey: "id", columns: [{ field: "number" }], action: { intent: "invoice.remind", label: { en: "Remind" }, args: { invoiceId: { field: "id" } } } },
      },
    } as never;
    expect(problems(d).some((p) => p.code === "undeclared_act")).toBe(true);
    d.manifest.acts = ["invoice.remind"];
    expect(problems(d)).toEqual([]);
    expect(describeDraft(d, m).changes).toEqual(["Send reminder for each selected row (asks you first)"]);
  });

  it("every card of the reference board is a view or a calculator card", () => {
    expect(clone().body.blocks.every((b) => isView(b.spec))).toBe(true);
  });
});
