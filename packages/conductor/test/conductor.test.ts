import { beforeEach, describe, expect, it } from "vitest";
import { signToken } from "@bisque/core";
import { contractHash, toManifest } from "@bisque/contract";
import { contract, sankeyDraft, expiringDraft } from "../../../examples/4caster-fixture/src";
import { createConductorApp, memoryRegistry, memoryUsage, ScriptedProvider, toolUse, TOOLS, type ModelBlock, type ModelRequest } from "../src";

const SECRET = "sk_test_4caster";
const OTHER_SECRET = "sk_test_other";
const ORIGIN = "http://localhost:5173";
const manifest = toManifest(contract);
let hash: string;

async function setup(respond: (req: ModelRequest, call: number) => ModelBlock[]) {
  const model = new ScriptedProvider(respond);
  const usage = memoryUsage();
  const registry = memoryRegistry([{ app: "4caster", secretKey: SECRET, allowedOrigins: [ORIGIN] }, { app: "other", secretKey: OTHER_SECRET, allowedOrigins: [] }]);
  const app = createConductorApp({ registry, model, usage });
  hash = await contractHash(manifest);
  const push = await app.request("/v1/apps/4caster/contracts", {
    method: "POST",
    headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" },
    body: JSON.stringify({ manifest, review: { contractHash: hash, signer: "dev@4caster", signedAt: "2026-11-02" } }),
  });
  expect(push.status).toBe(200);
  const token = await signToken({ app: "4caster", tenant: "stv-foods", sub: "ana", role: "member" }, SECRET);
  const post = (path: string, body: unknown, tok = token) =>
    app.request(path, { method: "POST", headers: { authorization: `Bearer ${tok}`, "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify(body) });
  const propose = (prompt: string, extra: Record<string, unknown> = {}) =>
    post("/v1/propose", { prompt, context: { page: "/", slot: "month.below-table", locale: "en", values: { month: "2026-10-01" } }, contract: { app: "4caster", version: "1.3.0", hash }, ...extra });
  return { app, model, usage, post, propose, token };
}

describe("push", () => {
  it("refuses a review signed for another contract, and a wrong secret", async () => {
    const { app } = await setup(() => []);
    const bad = await app.request("/v1/apps/4caster/contracts", {
      method: "POST",
      headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" },
      body: JSON.stringify({ manifest, review: { contractHash: "0".repeat(64), signer: "x", signedAt: "now" } }),
    });
    expect(bad.status).toBe(422);
    const wrong = await app.request("/v1/apps/4caster/contracts", { method: "POST", headers: { authorization: "Bearer nope" }, body: "{}" });
    expect(wrong.status).toBe(401);
  });
});

describe("propose", () => {
  it("returns a validated proposal (Flow A, A4)", async () => {
    const { propose, model, usage } = await setup(() => [toolUse("propose_spec", { draft: sankeyDraft })]);
    const res = await propose("show each product's % of sales by key account as a sankey");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ type: "proposal", repaired: false, draft: { kind: "spec", body: { component: "sankey" } } });
    // The model saw the schema and the glossary…
    const sys = model.requests[0].system.map((s) => s.text).join("\n");
    expect(sys).toContain("resource sales (derived)");
    expect(sys).toContain("glossary: sales =");
    expect(model.requests[0].system[0].cache).toBe(true);
    expect(usage.events[0]).toMatchObject({ kind: "model_call", callType: "spec", outcome: "proposal", tenant: "stv-foods" });
  });

  it("spends exactly one repair turn on invalid drafts, feeding problems back", async () => {
    const broken = structuredClone(sankeyDraft) as any;
    broken.manifest.reads = ["sales"];
    const { propose, model } = await setup((req, call) => [toolUse("propose_spec", { draft: call === 0 ? broken : sankeyDraft })]);
    const body = await (await propose("sankey")).json();
    expect(body).toMatchObject({ type: "proposal", repaired: true });
    const feedback = model.requests[1].messages.at(-1)!.content[0];
    expect(feedback).toMatchObject({ type: "tool_result", is_error: true });
    expect((feedback as { content: string }).content).toMatch(/reads key_accounts, which the manifest does not declare/);
    expect(model.requests[1].callType).toBe("repair");

    const { propose: p2, model: m2 } = await setup(() => [toolUse("propose_spec", { draft: broken })]);
    const failed = await (await p2("sankey")).json();
    expect(failed.type).toBe("error");
    expect(failed.problems.length).toBeGreaterThan(0);
    expect(m2.requests).toHaveLength(2);
  });

  it("validates with the caller's role", async () => {
    const { app, propose } = await setup(() => [toolUse("propose_spec", { draft: expiringDraft })]);
    expect((await (await propose("expiring lots to drafts")).json()).type).toBe("proposal");
    void app;
  });

  it("returns ask, answer and limit turns; limits are logged as demand", async () => {
    const turns: ModelBlock[][] = [
      [toolUse("ask", { question: "RON or pieces?", options: ["RON value", "Pieces"] })],
      [{ type: "text", text: "Use the + Add a view button." }],
      [toolUse("explain_limit", { message: "No email.", capability: "scheduled email", nearest: "A run-outs view" })],
    ];
    const { propose, usage } = await setup((_, call) => turns[call]);
    expect(await (await propose("sales chart")).json()).toEqual({ type: "ask", question: "RON or pieces?", options: ["RON value", "Pieces"] });
    expect(await (await propose("how do I add a view?")).json()).toEqual({ type: "answer", text: "Use the + Add a view button." });
    expect(await (await propose("email me every monday")).json()).toMatchObject({ type: "limit", capability: "scheduled email" });
    expect(usage.events.find((e) => e.kind === "ceiling")).toMatchObject({ capability: "scheduled email", tenant: "stv-foods" });
  });

  it("guards custody: undeclared context keys and unshared values are refused", async () => {
    const { post } = await setup(() => []);
    const base = { prompt: "x", contract: { app: "4caster", version: "1.3.0", hash } };
    const r1 = await post("/v1/propose", { ...base, context: { locale: "en", values: { month: "2026-10-01", revenue: 412880 } } });
    expect(r1.status).toBe(400);
    const r2 = await post("/v1/propose", { ...base, context: { locale: "en", values: {} }, sharedValues: { "products.name": ["Ciocolata X"] } });
    expect(r2.status).toBe(400);
    const r3 = await post("/v1/propose", { ...base, context: { locale: "en", values: {} }, sharedValues: { "key_accounts.name": ["Metro", "TABAC"] } });
    expect(r3.status).not.toBe(400);
  });

  it("rejects bad tokens and unknown contracts", async () => {
    const { post, propose } = await setup(() => []);
    const forged = await signToken({ app: "4caster", tenant: "stv-foods", sub: "ana", role: "admin" }, "wrong-secret");
    expect((await post("/v1/propose", {}, forged)).status).toBe(401);
    expect((await propose("x", { contract: { app: "4caster", version: "9.9.9", hash: "a".repeat(64) } })).status).toBe(409);
  });

  it("has no tool that writes or saves (Invariant 2)", () => {
    expect(TOOLS.map((t) => t.name).sort()).toEqual(["ask", "explain_limit", "propose_spec"]);
  });

  it("answers CORS preflights only for registered origins", async () => {
    const { app } = await setup(() => []);
    const ok = await app.request("/v1/propose", { method: "OPTIONS", headers: { origin: ORIGIN, "access-control-request-method": "POST" } });
    expect(ok.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    const no = await app.request("/v1/propose", { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "POST" } });
    expect(no.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("diagnostics", () => {
  const good = { valid: true, rows: ">50", distinct: { "key_accounts.name": "2-12", "products.name": "13-50" }, nullShare: { value: 0 }, otherBucket: "applied", truncated: false, renderErrors: [] };

  it("accepts bucketed diagnostics and repairs an empty preview once", async () => {
    const { propose, post, model } = await setup(() => [toolUse("propose_spec", { draft: sankeyDraft })]);
    const p = await (await propose("sankey")).json();
    expect(await (await post(`/v1/proposals/${p.proposalId}/diagnostics`, { proposal: p.proposalId, ...good })).json()).toEqual({ type: "ok" });
    const empty = { ...good, proposal: p.proposalId, rows: "0", distinct: { "key_accounts.name": "0", "products.name": "0" }, renderErrors: ["empty"] };
    const repaired = await (await post(`/v1/proposals/${p.proposalId}/diagnostics`, empty)).json();
    expect(repaired).toMatchObject({ type: "proposal", repaired: true });
    expect(JSON.stringify(model.requests.at(-1)!.messages.at(-1))).toMatch(/no rows/);
  });

  it("refuses anything that is not a bucket, or keys that are not columns", async () => {
    const { propose, post } = await setup(() => [toolUse("propose_spec", { draft: sankeyDraft })]);
    const p = await (await propose("sankey")).json();
    const url = `/v1/proposals/${p.proposalId}/diagnostics`;
    expect((await post(url, { ...good, proposal: p.proposalId, rows: 58 })).status).toBe(400);
    expect((await post(url, { ...good, proposal: p.proposalId, sample: [{ name: "Metro", value: 1200 }] })).status).toBe(400);
    expect((await post(url, { ...good, proposal: p.proposalId, distinct: { Metro: "1" } })).status).toBe(400);
  });

  it("only the proposing user can send diagnostics", async () => {
    const { propose, post } = await setup(() => [toolUse("propose_spec", { draft: sankeyDraft })]);
    const p = await (await propose("sankey")).json();
    const other = await signToken({ app: "4caster", tenant: "stv-foods", sub: "mihai", role: "member" }, SECRET);
    expect((await post(`/v1/proposals/${p.proposalId}/diagnostics`, { ...good, proposal: p.proposalId }, other)).status).toBe(403);
  });

  it("a user with the same tenant and id in another app cannot send diagnostics", async () => {
    const { propose, post } = await setup(() => [toolUse("propose_spec", { draft: sankeyDraft })]);
    const p = await (await propose("sankey")).json();
    const twin = await signToken({ app: "other", tenant: "stv-foods", sub: "ana", role: "member" }, OTHER_SECRET);
    expect((await post(`/v1/proposals/${p.proposalId}/diagnostics`, { ...good, proposal: p.proposalId }, twin)).status).toBe(403);
  });

  it("issues proposal ids that cannot be guessed from the previous one", async () => {
    const { propose } = await setup(() => [toolUse("propose_spec", { draft: sankeyDraft })]);
    const a = (await (await propose("sankey")).json()).proposalId as string;
    const b = (await (await propose("sankey")).json()).proposalId as string;
    expect(a).toMatch(/^p_[0-9a-f-]{36}$/);
    expect(b.slice(0, 10)).not.toBe(a.slice(0, 10));
  });
});
