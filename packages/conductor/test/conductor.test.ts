import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { signToken } from "@bisque/core";
import { contractHash, toManifest } from "@bisque/contract";
import { contract, sankeyDraft, expiringDraft } from "../../../examples/4caster-fixture/src";
import {
  createConductorApp,
  fileProposals,
  memoryLimiter,
  memoryProposals,
  memoryRegistry,
  memoryUsage,
  ScriptedProvider,
  toolUse,
  TOOLS,
  type AppConfig,
  type ConductorOptions,
  type ModelBlock,
  type ModelRequest,
  type OpenProposal,
} from "../src";

const SECRET = "sk_test_4caster";
const OTHER_SECRET = "sk_test_other";
const ORIGIN = "http://localhost:5173";
const manifest = toManifest(contract);
let hash: string;

async function setup(respond: (req: ModelRequest, call: number) => ModelBlock[], extra: Partial<ConductorOptions> & { maxBodyBytes?: number } = {}) {
  const model = new ScriptedProvider(respond);
  const usage = memoryUsage();
  const registry = memoryRegistry([
    { app: "4caster", secretKey: SECRET, allowedOrigins: [ORIGIN] },
    { app: "other", secretKey: OTHER_SECRET, allowedOrigins: [] },
  ]);
  const app = createConductorApp({ registry, model, usage, ...extra });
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
    post("/v1/propose", {
      prompt,
      context: { page: "/", slot: "month.below-table", locale: "en", values: { month: "2026-10-01" } },
      contract: { app: "4caster", version: "1.3.0", hash },
      ...extra,
    });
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

describe("standing instructions and workspace terms", () => {
  it("reach the model as labelled preferences in the user's turn", async () => {
    const { propose, model } = await setup(() => [{ type: "text", text: "ok" }]);
    const r = await propose("sales by account", { instructions: "Use pieces, not RON.", glossary: { "big accounts": "Alder and Brightway" } });
    expect(r.status).toBe(200);
    const turn = JSON.stringify(model.requests[0].messages.at(-1));
    expect(turn).toContain("The user's standing preferences (their own words; follow them when the contract allows): Use pieces, not RON.");
    expect(turn).toContain("- big accounts: Alder and Brightway");
    // Never in the cached system prompt, which is shared across users.
    expect(JSON.stringify(model.requests[0].system)).not.toContain("Use pieces");
  });

  it("are refused when longer than the protocol allows", async () => {
    const { propose } = await setup(() => []);
    expect((await propose("x", { instructions: "x".repeat(501) })).status).toBe(400);
    const many = Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`t${i}`, "m"]));
    expect((await propose("x", { glossary: many })).status).toBe(400);
  });
});

describe("push validation", () => {
  it("refuses a malformed manifest with its problems, before storing anything", async () => {
    const { app } = await setup(() => []);
    const bad = { ...manifest, resources: { sales: { fields: { id: { type: "text" } } } } };
    const res = await app.request("/v1/apps/4caster/contracts", {
      method: "POST",
      headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" },
      body: JSON.stringify({ manifest: bad, review: { contractHash: "0".repeat(64), signer: "x", signedAt: "now" } }),
    });
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error).toMatch(/malformed/);
    expect(body.problems.length).toBeGreaterThan(0);
  });
});

describe("key rotation", () => {
  const pushTo = (app: ReturnType<typeof createConductorApp>, key: string) =>
    app.request("/v1/apps/rot/contracts", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ manifest: { ...manifest, app: "rot" }, review: { contractHash: "0".repeat(64), signer: "x", signedAt: "now" } }),
    });
  const conductor = (cfg: Partial<AppConfig>) =>
    createConductorApp({
      registry: memoryRegistry([{ app: "rot", secretKey: "new", allowedOrigins: [], ...cfg }]),
      model: new ScriptedProvider(() => []),
      usage: memoryUsage(),
    });
  const whoami = async (app: ReturnType<typeof createConductorApp>, key: string) => {
    const tok = await signToken({ app: "rot", tenant: "t", sub: "u", role: "member" }, key);
    // An unknown contract is a 409, so anything but 401 means the token passed.
    return (await app.request("/v1/propose", { method: "POST", headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" }, body: "{}" })).status;
  };

  it("accepts tokens signed with a previous key until it is removed", async () => {
    expect(await whoami(conductor({ previousSecretKeys: ["old"] }), "old")).not.toBe(401);
    expect(await whoami(conductor({ previousSecretKeys: ["old"] }), "new")).not.toBe(401);
    expect(await whoami(conductor({}), "old")).toBe(401);
  });

  it("with a push key, only that key may push, and it does not sign tokens", async () => {
    const app = conductor({ pushKey: "pk_ci", previousSecretKeys: ["old"] });
    // 422: authorized, then refused for the review hash. 401: not authorized.
    expect((await pushTo(app, "pk_ci")).status).toBe(422);
    expect((await pushTo(app, "new")).status).toBe(401);
    expect((await pushTo(app, "old")).status).toBe(401);
    expect(await whoami(app, "pk_ci")).toBe(401);
  });

  it("without a push key, the current and previous secret keys may push", async () => {
    const app = conductor({ previousSecretKeys: ["old"] });
    expect((await pushTo(app, "new")).status).toBe(422);
    expect((await pushTo(app, "old")).status).toBe(422);
    expect((await pushTo(app, "")).status).toBe(401);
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
    const { propose, model } = await setup((_, call) => [toolUse("propose_spec", { draft: call === 0 ? broken : sankeyDraft })]);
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
    const r3 = await post("/v1/propose", { ...base, context: { locale: "en", values: {} }, sharedValues: { "key_accounts.name": ["Alder", "Brightway"] } });
    expect(r3.status).not.toBe(400);
  });

  it("rejects bad tokens and unknown contracts", async () => {
    const { post, propose } = await setup(() => []);
    const forged = await signToken({ app: "4caster", tenant: "stv-foods", sub: "ana", role: "admin" }, "wrong-secret");
    expect((await post("/v1/propose", {}, forged)).status).toBe(401);
    expect((await propose("x", { contract: { app: "4caster", version: "9.9.9", hash: "a".repeat(64) } })).status).toBe(409);
  });

  it("has no tool that writes or saves (Invariant 2)", () => {
    expect(TOOLS.map((t) => t.name).sort()).toEqual(["ask", "explain_limit", "propose_automation", "propose_spec", "propose_theme"]);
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
  const good = {
    valid: true,
    rows: ">50",
    distinct: { "key_accounts.name": "2-12", "products.name": "13-50" },
    nullShare: { value: 0 },
    otherBucket: "applied",
    truncated: false,
    renderErrors: [],
  };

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
    expect((await post(url, { ...good, proposal: p.proposalId, sample: [{ name: "Alder Foods", value: 1200 }] })).status).toBe(400);
    expect((await post(url, { ...good, proposal: p.proposalId, distinct: { Alder: "1" } })).status).toBe(400);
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

describe("limits", () => {
  const sankey = () => [toolUse("propose_spec", { draft: sankeyDraft })];

  it("refuses a user over their rate with 429 and Retry-After, without calling the model", async () => {
    const { propose, model, usage } = await setup(sankey, { limiter: memoryLimiter({ userPerMinute: 2 }) });
    expect((await propose("a")).status).toBe(200);
    expect((await propose("b")).status).toBe(200);
    const refused = await propose("c");
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await refused.json()).error).toMatch(/Too many requests/);
    expect(model.requests).toHaveLength(2);
    expect(usage.events.at(-1)).toMatchObject({ kind: "limited", reason: "user_rate", tenant: "stv-foods" });
  });

  it("frees the rate after a minute, and counts each user apart within the tenant limit", async () => {
    let t = Date.parse("2026-11-03T10:00:00Z");
    const { post } = await setup(sankey, { now: () => t, limiter: memoryLimiter({ userPerMinute: 1, tenantPerMinute: 2 }) });
    const mihai = await signToken({ app: "4caster", tenant: "stv-foods", sub: "mihai", role: "member" }, SECRET, 900, t);
    const ioana = await signToken({ app: "4caster", tenant: "stv-foods", sub: "ioana", role: "member" }, SECRET, 900, t);
    const asUser = (tok: string) => post("/v1/propose", { prompt: "x", context: { locale: "en", values: {} }, contract: { app: "4caster", version: "1.3.0", hash } }, tok);
    const ana = await signToken({ app: "4caster", tenant: "stv-foods", sub: "ana", role: "member" }, SECRET, 900, t);
    expect((await asUser(ana)).status).toBe(200);
    expect((await asUser(ana)).status).toBe(429);
    expect((await asUser(mihai)).status).toBe(200);
    // Ana and Mihai used the tenant's two, so Ioana's own unused allowance does not help.
    expect((await asUser(ioana)).status).toBe(429);
    t += 61_000;
    expect((await asUser(ana)).status).toBe(200);
  });

  it("stops a tenant at its daily token budget until the next UTC day", async () => {
    let t = Date.parse("2026-11-03T23:00:00Z");
    const sign = () => signToken({ app: "4caster", tenant: "stv-foods", sub: "ana", role: "member" }, SECRET, 900, t);
    const { post } = await setup(sankey, { now: () => t, limiter: memoryLimiter({ tenantTokensPerDay: 1 }) });
    const ask = async () => post("/v1/propose", { prompt: "x", context: { locale: "en", values: {} }, contract: { app: "4caster", version: "1.3.0", hash } }, await sign());
    expect((await ask()).status).toBe(200);
    const over = await ask();
    expect(over.status).toBe(429);
    expect((await over.json()).error).toMatch(/today's limit/);
    expect(Number(over.headers.get("retry-after"))).toBe(3600);
    t += 3_600_000;
    expect((await ask()).status).toBe(200);
  });

  it("applies the limit to a diagnostics repair, which also calls the model", async () => {
    const { propose, post, model } = await setup(sankey, { limiter: memoryLimiter({ userPerMinute: 1 }) });
    const p = await (await propose("sankey")).json();
    const empty = {
      proposal: p.proposalId,
      valid: true,
      rows: "0",
      distinct: { "key_accounts.name": "0", "products.name": "0" },
      nullShare: { value: 0 },
      otherBucket: "applied",
      truncated: false,
      renderErrors: ["empty"],
    };
    expect((await post(`/v1/proposals/${p.proposalId}/diagnostics`, empty)).status).toBe(429);
    expect(model.requests).toHaveLength(1);
  });

  it("can be turned off", async () => {
    const { propose } = await setup(sankey, { limiter: false });
    for (let i = 0; i < 25; i++) expect((await propose("x")).status).toBe(200);
  });
});

describe("request handling", () => {
  // Room for setup's push of the manifest, which goes through the same limit.
  const room = JSON.stringify(manifest).length + 1000;

  it("refuses an oversized body with 413 before reading it", async () => {
    const { propose, model } = await setup(() => [], { maxBodyBytes: room });
    const res = await propose("x".repeat(room));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "the request body is too large" });
    expect(model.requests).toHaveLength(0);
  });

  it("refuses an oversized body that does not declare its length", async () => {
    const { app, token, model } = await setup(() => [], { maxBodyBytes: room });
    const body = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode(JSON.stringify({ prompt: "x".repeat(room) })));
        c.close();
      },
    });
    const res = await app.request("/v1/propose", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body,
      duplex: "half",
    } as RequestInit);
    expect(res.status).toBe(413);
    expect(model.requests).toHaveLength(0);
  });

  it("answers malformed JSON with 400, not 500", async () => {
    const { app, token } = await setup(() => []);
    const res = await app.request("/v1/propose", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "{not json" });
    expect(res.status).toBe(400);
  });

  it("logs a failed model call and answers 503, without the provider's error text", async () => {
    const failure = Object.assign(new Error("overloaded: prompt was secret words"), { status: 529 });
    const { propose, usage } = await setup(() => {
      throw failure;
    });
    const res = await propose("secret words");
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toContain("secret");
    const logged = usage.events.find((e) => e.kind === "model_error");
    expect(logged).toMatchObject({ kind: "model_error", callType: "spec", provider: "scripted", status: 529, error: "Error", tenant: "stv-foods" });
    expect(JSON.stringify(logged)).not.toContain("secret");
  });
});

describe("proposal stores", () => {
  const proposal = (expires: number) =>
    ({ expires, repairsLeft: 1, messages: [{ role: "assistant", content: [{ type: "opaque", raw: { kept: true } }] }] }) as unknown as OpenProposal;
  const id = (n: number) => `p_00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

  it("memory: drops expired proposals, and the oldest beyond its cap", async () => {
    const store = memoryProposals(2);
    await store.put(id(1), proposal(100), 0);
    await store.put(id(2), proposal(100), 0);
    await store.put(id(3), proposal(100), 0);
    expect(await store.get(id(1))).toBeUndefined();
    expect(await store.get(id(3))).toBeDefined();
    await store.put(id(4), proposal(900), 500);
    expect(await store.get(id(2))).toBeUndefined();
  });

  it("file: survives a new store instance, in owner-only files, and refuses ids that name a path", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bisque-proposals-"));
    try {
      await fileProposals(dir).put(id(1), proposal(9_999), 0);
      const reopened = fileProposals(dir);
      expect(await reopened.get(id(1))).toEqual(proposal(9_999));
      expect(statSync(join(dir, `${id(1)}.json`)).mode & 0o777).toBe(0o600);
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(await reopened.get("../../etc/passwd")).toBeUndefined();
      await expect(reopened.put("../escape", proposal(1), 0)).rejects.toThrow(/bad proposal id/);
      await reopened.delete(id(1));
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("file: purges expired proposals as new ones arrive", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bisque-proposals-"));
    try {
      const store = fileProposals(dir);
      await store.put(id(1), proposal(100), 70_000);
      await store.put(id(2), proposal(999_999), 140_000);
      expect(readdirSync(dir)).toEqual([`${id(2)}.json`]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("carries a repair across conductor restarts when the store is shared", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bisque-proposals-"));
    try {
      const sankey = () => [toolUse("propose_spec", { draft: sankeyDraft })];
      const first = await setup(sankey, { proposals: fileProposals(dir) });
      const p = await (await first.propose("sankey")).json();
      const second = await setup(sankey, { proposals: fileProposals(dir) });
      const empty = {
        proposal: p.proposalId,
        valid: true,
        rows: "0",
        distinct: { "key_accounts.name": "0", "products.name": "0" },
        nullShare: { value: 0 },
        otherBucket: "applied",
        truncated: false,
        renderErrors: ["empty"],
      };
      expect(await (await second.post(`/v1/proposals/${p.proposalId}/diagnostics`, empty)).json()).toMatchObject({ type: "proposal", repaired: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
