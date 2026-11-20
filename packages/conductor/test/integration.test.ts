import { describe, expect, it } from "vitest";
import { signToken } from "@bisque/core";
import { contractHash, toManifest } from "@bisque/contract";
import { contract, sankeyDraft } from "../../../examples/4caster-fixture/src";
import {
  createConductorApp,
  fallbackProvider,
  GeminiProvider,
  memoryProposalStore,
  memoryUsage,
  OpenAIProvider,
  ProviderError,
  ScriptedProvider,
  staticRegistry,
  toChatMessages,
  toContents,
  toolUse,
  type ModelBlock,
  type ModelRequest,
  type ProposalStore,
} from "../src";

const SECRET = "sk_test_4caster";
const manifest = toManifest(contract);
const APPS = [{ app: "4caster", secretKey: SECRET, allowedOrigins: [] }];

async function setup(
  respond: (req: ModelRequest, call: number) => ModelBlock[],
  o: { role?: string; signed?: boolean; requireSignature?: boolean; admit?: () => string | null; proposals?: ProposalStore; basePath?: string } = {},
) {
  const hash = await contractHash(manifest);
  const model = new ScriptedProvider(respond);
  const usage = memoryUsage();
  const review = o.signed === false ? null : { contractHash: hash, signer: "george", signedAt: "2026-11-02" };
  const registry = staticRegistry(APPS, [{ manifest, review }], { requireSignature: o.requireSignature });
  const app = createConductorApp({ registry, model, usage, admit: o.admit, proposals: o.proposals, basePath: o.basePath });
  const token = await signToken({ app: "4caster", tenant: "stv-foods", sub: "ana", role: o.role ?? "admin" }, SECRET);
  const base = o.basePath ?? "";
  const post = (path: string, body: unknown) =>
    app.request(`${base}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const propose = (prompt: string, extra: Record<string, unknown> = {}) =>
    post("/v1/propose", {
      prompt,
      context: { page: "/", slot: "month.below-table", locale: "en", values: { month: "2026-10-01" } },
      contract: { app: "4caster", version: manifest.version, hash },
      ...extra,
    });
  return { app, model, usage, post, propose };
}

describe("theme proposals in the conductor", () => {
  it("returns validated tokens and passes the current theme to the model", async () => {
    const { propose, model, usage } = await setup(() => [toolUse("propose_theme", { tokens: { accent: "#0f5c8a" }, note: "Your blue." })]);
    const body = await (await propose("use our company blue #0f5c8a", { theme: { accent: "#2f6fdb" } })).json();
    expect(body).toMatchObject({ type: "theme", tokens: { accent: "#0f5c8a" }, repaired: false, note: "Your blue." });
    expect(JSON.stringify(model.requests[0].messages)).toContain('Current theme: {\\"accent\\":\\"#2f6fdb\\"}');
    expect(model.requests[0].tools.map((t) => t.name)).toContain("propose_theme");
    expect(usage.events[0]).toMatchObject({ outcome: "theme" });
  });

  it("feeds a member's refusal back for one repair, where the model explains the limit", async () => {
    const { propose, model } = await setup(
      (_, call) =>
        call === 0
          ? [toolUse("propose_theme", { tokens: { accent: "#0f5c8a" } })]
          : [toolUse("explain_limit", { message: "Only admins change the colours.", capability: "theme (member)" })],
      { role: "member" },
    );
    const body = await (await propose("make it blue")).json();
    expect(body).toMatchObject({ type: "limit", capability: "theme (member)" });
    expect(JSON.stringify(model.requests[1].messages)).toContain("cannot change the workspace theme");
  });

  it("rejects undeclared theme tokens in the request (custody guard)", async () => {
    const { propose } = await setup(() => []);
    expect((await propose("x", { theme: { secretColour: "#000000" } })).status).toBe(400);
  });
});

describe("hosting the conductor inside the host", () => {
  it("serves the bundled contract only when the review is signed for its hash", async () => {
    const unsigned = await setup(() => [toolUse("propose_spec", { draft: sankeyDraft })], { signed: false });
    const refused = await unsigned.propose("x");
    expect(refused.status).toBe(409);
    // Says what to do, not "run bisque push", which an in-process host never needs.
    expect((await refused.json()).error).toMatch(/no signed review sheet; run bisque review --sign/);
    expect(unsigned.model.requests.length).toBe(0);
    const dev = await setup(() => [toolUse("propose_spec", { draft: sankeyDraft })], { signed: false, requireSignature: false });
    expect((await (await dev.propose("x")).json()).type).toBe("proposal");
    const signed = await setup(() => [toolUse("propose_spec", { draft: sankeyDraft })]);
    expect((await (await signed.propose("x")).json()).type).toBe("proposal");
  });

  it("tells a stale page to reload instead of blaming the contract", async () => {
    const { app } = await setup(() => []);
    const token = await signToken({ app: "4caster", tenant: "t", sub: "u", role: "member" }, SECRET);
    const r = await app.request("/v1/propose", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ prompt: "x", context: { locale: "en", values: {} }, contract: { app: "4caster", version: "0.0.1", hash: "b".repeat(64) } }),
    });
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatch(/reload/);
  });

  it("mounts under a base path", async () => {
    const { propose, app } = await setup(() => [toolUse("propose_spec", { draft: sankeyDraft })], { basePath: "/api/bisque" });
    expect((await app.request("/api/bisque/health")).status).toBe(200);
    expect((await propose("x")).status).toBe(200);
  });

  it("lets the host refuse a call before it reaches the model (plan, daily cap)", async () => {
    const { propose, model } = await setup(() => [toolUse("propose_spec", { draft: sankeyDraft })], { admit: () => "Daily limit reached." });
    expect(await (await propose("x")).json()).toEqual({ type: "error", message: "Daily limit reached." });
    expect(model.requests.length).toBe(0);
  });

  it("keeps open proposals in a pluggable store, so diagnostics work across instances", async () => {
    const shared = memoryProposalStore();
    const a = await setup(() => [toolUse("propose_spec", { draft: sankeyDraft })], { proposals: shared });
    const p = await (await a.propose("x")).json();
    const b = await setup(() => [toolUse("propose_spec", { draft: sankeyDraft })], { proposals: shared });
    const diag = {
      proposal: p.proposalId,
      valid: true,
      rows: "13-50",
      distinct: { "key_accounts.name": "2-12" },
      nullShare: { value: 0 },
      otherBucket: "not needed",
      truncated: false,
      renderErrors: [],
    };
    const r = await b.post(`/v1/proposals/${p.proposalId}/diagnostics`, diag);
    expect(await r.json()).toEqual({ type: "ok" });
  });
});

const req: ModelRequest = {
  system: [{ text: "sys", cache: true }],
  messages: [
    { role: "user", content: [{ type: "text", text: "make a chart" }] },
    {
      role: "assistant",
      content: [
        { type: "text", text: "ok" },
        { type: "tool_use", id: "c1", name: "propose_spec", input: { draft: {} }, provider: { thoughtSignature: "sig" } },
      ],
    },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: "bad limit", is_error: true }] },
  ],
  tools: [{ name: "propose_spec", description: "d", input_schema: { type: "object" } }],
  effort: "low",
  maxTokens: 100,
  callType: "repair",
};

describe("providers", () => {
  it("maps conversations to Gemini, keeping thought signatures and naming function responses", () => {
    const c = toContents(req.messages);
    expect(c.map((x) => x.role)).toEqual(["user", "model", "user"]);
    expect(c[1].parts[1]).toEqual({ functionCall: { id: "c1", name: "propose_spec", args: { draft: {} } }, thoughtSignature: "sig" });
    expect(c[2].parts[0]).toEqual({ functionResponse: { id: "c1", name: "propose_spec", response: { content: "bad limit", error: true } } });
  });

  it("parses a Gemini function call and its usage", async () => {
    const fetch = async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.tools[0].functionDeclarations[0].parametersJsonSchema).toEqual({ type: "object" });
      return new Response(
        JSON.stringify({
          candidates: [
            { content: { parts: [{ functionCall: { name: "ask", args: { question: "Which?", options: ["a", "b"] } }, thoughtSignature: "s2" }] }, finishReason: "STOP" },
          ],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, cachedContentTokenCount: 4 },
          modelVersion: "gemini-2.5-flash",
        }),
      );
    };
    const r = await new GeminiProvider({ apiKey: "k", fetch: fetch as typeof globalThis.fetch }).complete(req);
    expect(r.stopReason).toBe("tool_use");
    expect(r.content[0]).toMatchObject({ type: "tool_use", name: "ask", provider: { thoughtSignature: "s2" } });
    // Cached content is counted once, as cacheRead, never again as input: budgets mean the same for every provider.
    expect(r.usage).toMatchObject({ input: 6, output: 5, cacheRead: 4 });
    expect(r.provider).toBe("gemini");
  });

  it("counts OpenAI's cached prompt tokens once, as cacheRead", async () => {
    const fetch = async () =>
      new Response(
        JSON.stringify({
          model: "m",
          choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{ id: "c1", function: { name: "ask", arguments: '{"question":"?","options":["a","b"]}' } }] } }],
          usage: { prompt_tokens: 1000, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 900 } },
        }),
      );
    const r = await new OpenAIProvider({ apiKey: "k", fetch: fetch as unknown as typeof globalThis.fetch }).complete(req);
    expect(r.usage).toEqual({ input: 100, output: 20, cacheRead: 900, cacheWrite: 0 });
  });

  it("maps conversations to OpenAI tool calls and tool messages", () => {
    const msgs = toChatMessages(req);
    expect(msgs.map((x) => x.role)).toEqual(["system", "user", "assistant", "tool"]);
    expect(msgs[2]).toMatchObject({ content: "ok", tool_calls: [{ id: "c1", function: { name: "propose_spec", arguments: '{"draft":{}}' } }] });
    expect(msgs[3]).toEqual({ role: "tool", tool_call_id: "c1", content: "bad limit" });
  });

  it("falls back on rate limits and missing keys, not on bad requests", async () => {
    const limited = {
      name: "a",
      complete: async () => {
        throw new ProviderError("a", 429, "quota");
      },
    };
    const ok = new ScriptedProvider(() => [{ type: "text", text: "hi" }]);
    const r = await fallbackProvider([new GeminiProvider({ apiKey: "" }), limited, ok]).complete(req);
    expect(r.provider).toBe("scripted");
    const bad = {
      name: "b",
      complete: async () => {
        throw new ProviderError("b", 400, "bad schema");
      },
    };
    await expect(fallbackProvider([bad, ok]).complete(req)).rejects.toThrow(/bad schema/);
    const o = new OpenAIProvider({ apiKey: "" });
    await expect(o.complete(req)).rejects.toBeInstanceOf(ProviderError);
  });
});
