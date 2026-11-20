import { describe, expect, it, vi } from "vitest";
import type { Identity } from "@bisque/core";
import { toManifest } from "@bisque/contract";
import { contract, createActions, createHostState, seedStore } from "../../../examples/4caster-fixture/src";
import { createIntentRunner, createNavigator, type ConfirmRequest } from "../src/intents";

const manifest = toManifest(contract);
const ana: Identity = { tenant: "stv-foods", user: "ana", role: "member", locale: "en" };

function setup(confirmAnswer = true, now = () => 0) {
  const host = createHostState(seedStore());
  const confirm = vi.fn(async (_: ConfirmRequest) => confirmAnswer);
  const flag = vi.fn();
  const run = createIntentRunner({ contract, manifest, handlers: createActions(host) as never, identity: () => ana, confirm, flag, now });
  return { host, confirm, flag, run };
}

const draftCall = (i: number) => ({
  name: `Clearance ${i}`,
  type: "discount",
  productIds: [`p${i}`],
  keyAccountIds: [],
  dateFrom: "2026-11-02",
  dateTo: "2026-12-02",
  discountPct: 10,
});

describe("intent runner (P3, Invariant 5)", () => {
  it("refuses an intent the artifact did not declare, and flags it", async () => {
    const { run, flag, host } = setup();
    const before = host.get().campaigns.length;
    const out = await run({ artifactId: "a1", acts: [], intent: "campaign.draft", calls: [draftCall(1)] });
    expect(out).toMatchObject({ ok: false, error: "undeclared" });
    expect(flag).toHaveBeenCalledWith("a1", expect.stringContaining("campaign.draft"));
    expect(host.get().campaigns.length).toBe(before);
  });

  it("refuses intents the host never declared, even if the artifact lists them", async () => {
    const { run } = setup();
    expect(await run({ artifactId: "a1", acts: ["orders.delete"], intent: "orders.delete", calls: [{}] })).toMatchObject({ ok: false, error: "undeclared" });
  });

  it("checks arguments against the host schema before confirming", async () => {
    const { run, confirm } = setup();
    const out = await run({ artifactId: "a1", acts: ["campaign.draft"], intent: "campaign.draft", calls: [{ ...draftCall(1), discountPct: 95 }] });
    expect(out).toMatchObject({ ok: false, error: "args" });
    expect(confirm).not.toHaveBeenCalled();
  });

  it("enforces the declared batch size", async () => {
    const { run } = setup();
    const calls = Array.from({ length: 21 }, (_, i) => draftCall(i));
    expect(await run({ artifactId: "a1", acts: ["campaign.draft"], intent: "campaign.draft", calls })).toMatchObject({ ok: false, error: "batch" });
  });

  it("writes nothing when the user cancels the host confirm", async () => {
    const { run, host } = setup(false);
    const before = host.get().campaigns.length;
    expect(await run({ artifactId: "a1", acts: ["campaign.draft"], intent: "campaign.draft", calls: [draftCall(1)] })).toMatchObject({ ok: false, error: "cancelled" });
    expect(host.get().campaigns.length).toBe(before);
  });

  it("confirms a batch once with the exact arguments, attributes the audit rows, and undoes all of it (I12)", async () => {
    const { run, host, confirm } = setup();
    const before = host.get().campaigns.length;
    const out = await run({ artifactId: "a1", acts: ["campaign.draft"], intent: "campaign.draft", calls: [draftCall(1), draftCall(2), draftCall(3)], artifactTitle: "Expiring" });
    expect(confirm).toHaveBeenCalledTimes(1);
    const req = confirm.mock.calls[0][0];
    expect(req.calls).toHaveLength(3);
    expect(req.calls[1]).toMatchObject({ name: "Clearance 2", discountPct: 10 });
    expect(req.fields.discountPct).toMatchObject({ format: "percent" });
    expect(out.ok).toBe(true);
    expect(host.get().campaigns.length).toBe(before + 3);
    expect(host.get().audit_log.filter((a) => a.artifact_id === "a1" && a.op === "INSERT")).toHaveLength(3);
    if (out.ok) await out.undo!();
    expect(host.get().campaigns.length).toBe(before);
  });

  it("reports a batch that fails part way and offers to undo the calls already written", async () => {
    const host = createHostState(seedStore());
    const actions = createActions(host);
    const failOnThird = async (args: { name: string }, ctx: never) => {
      if (args.name === "Clearance 3") throw new Error("database unavailable");
      return actions["campaign.draft"](args as never, ctx);
    };
    const run = createIntentRunner({ contract, manifest, handlers: { ...actions, "campaign.draft": failOnThird } as never, identity: () => ana, confirm: async () => true });
    const before = host.get().campaigns.length;
    const out = await run({ artifactId: "a1", acts: ["campaign.draft"], intent: "campaign.draft", calls: [1, 2, 3, 4].map(draftCall) });
    expect(out).toMatchObject({ ok: false, error: "failed", message: "database unavailable (2 of 4 done)" });
    expect(host.get().campaigns.length).toBe(before + 2);
    await out.undo!();
    expect(host.get().campaigns.length).toBe(before);
  });

  it("undoes in reverse order of writing, every time it is called", async () => {
    const order: string[] = [];
    const handler = async (args: { name: string }) => ({ undo: () => void order.push(args.name) });
    const run = createIntentRunner({ contract, manifest, handlers: { "campaign.draft": handler } as never, identity: () => ana, confirm: async () => true });
    const out = await run({ artifactId: "a1", acts: ["campaign.draft"], intent: "campaign.draft", calls: [1, 2, 3].map(draftCall) });
    await out.undo!();
    await out.undo!();
    expect(order).toEqual(["Clearance 3", "Clearance 2", "Clearance 1", "Clearance 3", "Clearance 2", "Clearance 1"]);
  });

  it("rate-limits per user and intent across views, counting a batch as one unit", async () => {
    let t = 0;
    const { run } = setup(true, () => t);
    // Spread over five views: still one user's five calls.
    const call = (view = "a1") => run({ artifactId: view, acts: ["campaign.draft"], intent: "campaign.draft", calls: [draftCall(1), draftCall(2)] });
    for (let i = 0; i < 5; i++) expect((await call(`a${i}`)).ok).toBe(true);
    expect(await call("a9")).toMatchObject({ ok: false, error: "rate" });
    t = 61_000;
    expect((await call()).ok).toBe(true);
  });

  it("runs toast-undo intents without a confirm", async () => {
    const { run, confirm, host } = setup();
    const out = await run({ artifactId: "a2", acts: ["note.add"], intent: "note.add", calls: [{ productId: "p1", body: "late", kind: "supplier_delay" }] });
    expect(out.ok).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(host.get().notes.at(-1)).toMatchObject({ body: "late" });
  });
});

describe("navigation intents (I6)", () => {
  it("calls the host handler only for declared navigation with valid args", () => {
    const open = vi.fn();
    const nav = createNavigator(contract, { "open.product": open });
    expect(nav("open.product", { productId: "p3" })).toBe(true);
    expect(open).toHaveBeenCalledWith({ productId: "p3" });
    expect(nav("open.product", { productId: 3 })).toBe(false);
    expect(nav("open.admin", {})).toBe(false);
  });
});
