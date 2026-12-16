import { describe, expect, it } from "vitest";
import { toManifest } from "@bisquejs/contract";
import { describeAutomation, reportFromBoard, runAutomation, validateAutomation, type AutomationMessage, type Draft } from "@bisquejs/spec";
import { analysisDraft, cfoDraft, financeContract, seedFinance, FINANCE_TODAY } from "../src";

const m = toManifest(financeContract);
const store = seedFinance();
const load = async (r: string) => (store as unknown as Record<string, Record<string, unknown>[]>)[r] ?? [];
const monday = { every: "week", on: "mon" } as const;
const now = new Date(`${FINANCE_TODAY}T06:00:00Z`);

describe("a page sent as a scheduled message", () => {
  it("turns the CFO page into one weekly message with every card", async () => {
    const { automation, skipped } = reportFromBoard(cfoDraft as unknown as Draft, m, { role: "member", schedule: monday, channel: "email" });
    expect(skipped).toEqual([]);
    const v = validateAutomation(automation, m, { role: "member" });
    expect(v.problems).toEqual([]);
    expect(automation.sections).toHaveLength(7);
    expect(automation.manifest.reads.sort()).toEqual(["bank_accounts", "bills", "customers", "invoices", "suppliers"]);
    const d = describeAutomation(automation, m);
    expect(d.lines[0]).toMatch(/^Every Monday morning, checks: /);
    expect(d.lines).toContain(
      "The message also shows “Outstanding receivables”, “Overdue receivables”, “Overdue customer invoices”, “Supplier payments due in the next 30 days”, “Revenue and net income by month”, “Net profit margin by month” and “Monthly comparison”, as they are on the day it is sent.",
    );
    expect(d.changes).toEqual(["Sends email to you only"]);

    const sent: AutomationMessage[] = [];
    const out = await runAutomation(
      { id: "r1", role: "member", automation, createdAt: "2026-11-01T00:00:00Z" },
      { manifest: m, now, load, notify: async (x) => void sent.push(x), force: true },
    );
    expect(out.state.lastStatus).toBe("sent");
    const msg = sent[0];
    expect(msg.title).toBe("CFO early warning");
    expect(msg.rows[0].cash).toBe(store.bank_accounts.reduce((a, b) => a + b.balance, 0));
    expect(msg.sections!.map((s) => s.title)[0]).toBe("Outstanding receivables");
    // Computed columns run on the server as on the page.
    const overdue = msg.sections!.find((s) => s.title === "Overdue customer invoices")!;
    expect(overdue.columns.map((c) => c.label)).toEqual(["invoice", "customer", "due date", "outstanding", "days overdue"]);
    expect(overdue.rows.every((r) => (r.days_overdue as number) > 0)).toBe(true);
    const monthly = msg.sections!.find((s) => s.title === "Monthly comparison")!;
    expect(monthly.rows).toHaveLength(6);
    expect(monthly.rows.some((r) => (r.net_income as number) < 0)).toBe(true);
  });

  it("sends a page as it opens: empty filters drop out, calculators and clicks stay on the page", async () => {
    const { automation, skipped } = reportFromBoard(analysisDraft as unknown as Draft, m, { role: "member", schedule: { every: "month", day: 1 }, channel: "email" });
    expect(skipped).toEqual([
      { title: "Cash runway", why: "calculator cards are worked out on the page" },
      { title: "Share of billing collected", why: "a message carries at most 8 parts" },
    ]);
    expect(validateAutomation(automation, m, { role: "member" }).problems).toEqual([]);
    const sent: AutomationMessage[] = [];
    await runAutomation(
      { id: "r2", role: "member", automation, createdAt: "2026-11-01T00:00:00Z" },
      { manifest: m, now, load, notify: async (x) => void sent.push(x), force: true },
    );
    const unpaid = sent[0].sections!.find((s) => s.title === "Unpaid invoices by age")!;
    expect(unpaid.rows.length + unpaid.more).toBe(store.invoices.filter((i) => i.status === "sent").length);
    const forecast = sent[0].sections!.find((s) => s.title === "Revenue with a 3-month forecast")!;
    expect(forecast.rows).toHaveLength(9);
  });

  it("refuses sections without a message, params in sections and undeclared reads", () => {
    const { automation } = reportFromBoard(cfoDraft as unknown as Draft, m, { role: "member", schedule: monday, channel: "email" });
    const noNotify = {
      ...automation,
      then: { intent: "invoice.remind", args: { invoiceId: { field: "id" } } },
      manifest: { ...automation.manifest, acts: ["invoice.remind"], channels: [] },
    };
    expect(validateAutomation(noNotify, m, { role: "member" }).problems.some((p) => p.path === "sections")).toBe(true);
    const withParam = structuredClone(automation);
    withParam.sections![2].data.where = [["status", "=", { param: "s" }]];
    expect(validateAutomation(withParam, m, { role: "member" }).problems.length).toBeGreaterThan(0);
    const fewerReads = { ...automation, manifest: { ...automation.manifest, reads: ["bank_accounts", "invoices"] } };
    expect(validateAutomation(fewerReads, m, { role: "member" }).ok).toBe(false);
  });
});
