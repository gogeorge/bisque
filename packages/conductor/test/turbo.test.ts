import { describe, expect, it } from "vitest";
import { signToken } from "@bisquejs/core";
import { contractHash, FEATURE_IDS, FEATURES, toManifest, type ContractManifest } from "@bisquejs/contract";
import { contract, leaderboardDraft, monthAddonDraft } from "../../../examples/4caster-fixture/src";
import { createConductorApp, memoryRegistry, memoryUsage, ScriptedProvider, toolUse, type ModelBlock, type ModelRequest } from "../src";

const SECRET = "sk_test_4caster";
const ORIGIN = "http://localhost:5173";
const manifest = toManifest(contract);

async function setup(respond: (req: ModelRequest, call: number) => ModelBlock[], m: ContractManifest = manifest) {
  const model = new ScriptedProvider(respond);
  const usage = memoryUsage();
  const app = createConductorApp({ registry: memoryRegistry([{ app: "4caster", secretKey: SECRET, allowedOrigins: [ORIGIN] }]), model, usage });
  const hash = await contractHash(m);
  await app.request("/v1/apps/4caster/contracts", {
    method: "POST",
    headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" },
    body: JSON.stringify({ manifest: m, review: { contractHash: hash, signer: "dev", signedAt: "2026-12-01" } }),
  });
  const token = await signToken({ app: "4caster", tenant: "stv-foods", sub: "ana", role: "member" }, SECRET);
  const post = (path: string, body: unknown) =>
    app.request(path, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify(body) });
  const propose = (prompt: string, extra: Record<string, unknown> = {}) =>
    post("/v1/propose", {
      prompt,
      context: { page: "/", slot: "month.below-table", locale: "en", values: { month: "2026-10-01" } },
      contract: { app: "4caster", version: "1.5.0", hash },
      ...extra,
    });
  return { model, usage, post, propose };
}

const json = async (r: Response) => (await r.json()) as Record<string, unknown>;

describe("Bisque Turbo in the conductor", () => {
  it("offers code only when the user turned Turbo on, and tells the model so", async () => {
    const { propose, model } = await setup(() => [toolUse("propose_code", { draft: leaderboardDraft() })]);
    const off = await json(await propose("a leaderboard"));
    expect(off).toMatchObject({ type: "limit", capability: "turbo", message: expect.stringContaining("/turbo") });
    expect(JSON.stringify(model.requests[0].messages)).toContain('\\"turbo\\":\\"off\\"');
    // Requests without Turbo keep the shared system prompt: the guide is sent only in Turbo chats.
    expect(model.requests[0].system.map((s) => s.text).join("\n")).not.toContain("propose_code.draft");
    const on = await json(await propose("a leaderboard", { turbo: true }));
    expect(on).toMatchObject({ type: "code", repaired: false, draft: { kind: "code", manifest: { reads: ["sales", "products"], acts: ["note.add"] } } });
    expect(JSON.stringify(model.requests[1].messages)).toContain('\\"turbo\\":\\"on\\"');
    // In a Turbo chat the guide is the last cached system block, after the prefix every request shares.
    expect(model.requests[1].system.at(-1)?.text).toContain("## Code format (propose_code.draft)");
    expect(model.requests[1].system[0].text).toBe(model.requests[0].system[0].text);
  });

  it("validates code drafts and spends one repair turn on them", async () => {
    const bad = { ...leaderboardDraft(), placement: { slot: "nowhere" }, manifest: { reads: ["sales", "invoices"], acts: [] } };
    const { propose, model } = await setup((_, call) => [toolUse("propose_code", { draft: call === 0 ? bad : leaderboardDraft() })]);
    const r = await json(await propose("a leaderboard", { turbo: true }));
    expect(r).toMatchObject({ type: "code", repaired: true });
    const repair = JSON.stringify(model.requests[1].messages.at(-1));
    expect(repair).toContain('unknown slot \\"nowhere\\"');
    expect(repair).toContain('unknown resource \\"invoices\\"');
  });

  it("revises a code draft sent as current", async () => {
    const { propose, model } = await setup(() => [toolUse("propose_code", { draft: leaderboardDraft() })]);
    const r = await json(await propose("start on pieces", { turbo: true, current: leaderboardDraft() }));
    expect(r.type).toBe("code");
    expect(JSON.stringify(model.requests[0].messages)).toContain("Current code draft (revise this");
  });

  it("takes code diagnostics as error kinds and buckets only, and repairs once", async () => {
    const { propose, post, model } = await setup(() => [toolUse("propose_code", { draft: leaderboardDraft() })]);
    const r = await json(await propose("a leaderboard", { turbo: true }));
    const id = r.proposalId as string;
    const path = `/v1/proposals/${id}/diagnostics`;
    // A runtime error's message could quote the user's data: refused.
    expect(
      (await post(path, { kind: "code", proposal: id, error: { phase: "view", name: "TypeError", line: 3, message: "Pear is undefined" }, rows: "2-12", nodes: "0" })).status,
    ).toBe(400);
    // Free-form error names, extra keys and raw counts are refused.
    expect((await post(path, { kind: "code", proposal: id, error: { phase: "view", name: "Pear" }, rows: "2-12", nodes: "0" })).status).toBe(400);
    expect((await post(path, { kind: "code", proposal: id, rows: 7, nodes: "0" })).status).toBe(400);
    expect((await post(path, { kind: "code", proposal: id, rows: "2-12", nodes: "0", values: ["Pear"] })).status).toBe(400);
    // A line outside the source cannot carry a number in disguise.
    expect((await post(path, { kind: "code", proposal: id, error: { phase: "view", name: "TypeError", line: 9999 }, rows: "2-12", nodes: "0" })).status).toBe(400);
    // Spec-shaped diagnostics for a code proposal are refused.
    expect((await post(path, { proposal: id, valid: true, rows: "0", distinct: {}, nullShare: {}, otherBucket: "not set", truncated: false, renderErrors: [] })).status).toBe(400);
    const ok = await json(await post(path, { kind: "code", proposal: id, error: { phase: "view", name: "TypeError", line: 3 }, rows: "2-12", nodes: "0" }));
    expect(ok).toMatchObject({ type: "code", repaired: true });
    const sent = JSON.stringify(model.requests.at(-1)!.messages.at(-1));
    expect(sent).toContain("view, TypeError at line 3");
  });

  it("is on for every app that has not turned it off, and refuses code where the contract says turbo: false", async () => {
    // The 4caster contract says nothing about turbo: any user may turn it on.
    expect(manifest.turbo).toBeUndefined();
    const off = toManifest({ ...contract, turbo: false });
    const { propose, model } = await setup(() => [toolUse("propose_code", { draft: leaderboardDraft() })], off);
    const r = await json(await propose("x", { turbo: true }));
    expect(r).toMatchObject({ type: "limit", capability: "turbo", message: "Code artifacts are turned off in this app." });
    // The model is told nothing about turbo there, and gets no guide.
    expect(JSON.stringify(model.requests[0].messages)).not.toContain("turbo");
    expect(model.requests[0].system.map((s) => s.text).join("\n")).not.toContain("propose_code.draft");
    expect((await propose("x", { turbo: true, current: leaderboardDraft() })).status).toBe(403);
  });

  describe("feature tiers", () => {
    it("takes code without /turbo once the app moves code to main, and keeps /turbo for what stays behind it", async () => {
      const m = toManifest({ ...contract, features: { code: "main", addons: "main", hooks: "main", layouts: "main", commands: "main" } });
      const { propose, model } = await setup(() => [toolUse("propose_code", { draft: monthAddonDraft() })], m);
      // Memory is still behind Turbo: the add-on uses bisque.store, so it needs /turbo.
      const without = await json(await propose("tone rows"));
      expect(without.type).not.toBe("code");
      const sent = JSON.stringify(model.requests[0].messages);
      expect(sent).toContain('\\"code\\":\\"on\\"');
      expect(sent).toContain('\\"turbo\\":\\"off\\"');
      expect(sent).toContain("withTurbo");
      expect(JSON.stringify(model.requests[1].messages.at(-1))).toContain(`${FEATURES.memory.label} needs /turbo in this chat`);
      // The guide covers only what this chat may use: no bisque.store without /turbo.
      expect(model.requests[0].system.at(-1)?.text).toContain("## Code format (propose_code.draft)");
      expect(model.requests[0].system.at(-1)?.text).not.toContain("bisque.store");
      const withTurbo = await json(await propose("tone rows", { turbo: true }));
      expect(withTurbo).toMatchObject({ type: "code" });
    });

    it("retires Turbo when every feature is main: no turbo in the context, code on for everyone", async () => {
      const all = Object.fromEntries(FEATURE_IDS.map((f) => [f, "main"]));
      const m = toManifest({ ...contract, features: all });
      const { propose, model } = await setup(() => [toolUse("propose_code", { draft: monthAddonDraft() })], m);
      const r = await json(await propose("tone rows"));
      expect(r).toMatchObject({ type: "code" });
      const sent = JSON.stringify(model.requests[0].messages);
      expect(sent).toContain('\\"code\\":\\"on\\"');
      expect(sent).not.toContain('\\"turbo\\"');
      expect(sent).not.toContain("withTurbo");
    });

    it("refuses a feature the app turned off, even in a Turbo chat", async () => {
      const m = toManifest({ ...contract, features: { memory: "off" } });
      const { propose, model } = await setup(() => [toolUse("propose_code", { draft: monthAddonDraft() })], m);
      const r = await json(await propose("tone rows", { turbo: true }));
      expect(r.type).not.toBe("code");
      expect(JSON.stringify(model.requests[1].messages.at(-1))).toContain(`${FEATURES.memory.label} is turned off in this app`);
      expect(model.requests[0].system.at(-1)?.text).not.toContain("bisque.store");
    });
  });
});
