import { describe, expect, it } from "vitest";
import { signToken, type TokenClaims } from "@bisque/core";
import { contractHash, toManifest } from "@bisque/contract";
import { contract, sankeyDraft } from "../../../examples/4caster-fixture/src";
import { createConductorApp, type KeyValue, kvLimiter, kvProposals, kvRegistry, memoryKv, memoryUsage, type OpenProposal, redisRestKv, ScriptedProvider, toolUse } from "../src";
import { kvFromEnv } from "../src/env";

const claims = (sub = "ana", tenant = "t1"): TokenClaims => ({ app: "4caster", tenant, sub, role: "member", iat: 0, exp: 1 });
const T0 = Date.UTC(2026, 10, 13, 10, 0, 0);

/** A Redis that understands the five commands redisRestKv sends, behind the REST protocol. */
function fakeRedis(clock: () => number) {
  const db = new Map<string, { v: string; exp?: number }>();
  const live = (k: string) => {
    const e = db.get(k);
    if (e?.exp !== undefined && e.exp <= clock()) db.delete(k);
    return db.get(k);
  };
  const run = ([cmd, k, ...rest]: (string | number)[]): unknown => {
    const key = String(k);
    switch (cmd) {
      case "GET":
        return live(key)?.v ?? null;
      case "SET":
        db.set(key, { v: String(rest[0]), ...(rest[1] === "PX" ? { exp: clock() + Number(rest[2]) } : {}) });
        return "OK";
      case "DEL":
        return db.delete(key) ? 1 : 0;
      case "INCRBY": {
        const e = live(key);
        const n = Number(e?.v ?? 0) + Number(rest[0]);
        db.set(key, { v: String(n), ...(e?.exp !== undefined ? { exp: e.exp } : {}) });
        return n;
      }
      case "PEXPIRE": {
        const e = live(key);
        if (!e) return 0;
        e.exp = clock() + Number(rest[0]);
        return 1;
      }
      default:
        return undefined;
    }
  };
  const calls: { url: string; auth: string | null; body: unknown }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push({ url, auth: new Headers(init.headers).get("authorization"), body });
    if (new Headers(init.headers).get("authorization") !== "Bearer tok") return new Response("unauthorized", { status: 401 });
    const out = url.endsWith("/pipeline") ? (body as (string | number)[][]).map((c) => ({ result: run(c) })) : { result: run(body) };
    return Response.json(out);
  }) as typeof globalThis.fetch;
  return { db, fetch, calls };
}

/** Both implementations must behave the same, so every store test runs against each. */
function kvs(): [string, () => { kv: KeyValue; tick: (ms: number) => void }][] {
  return [
    [
      "memoryKv",
      () => {
        let now = T0;
        return { kv: memoryKv(() => now), tick: (ms) => void (now += ms) };
      },
    ],
    [
      "redisRestKv",
      () => {
        let now = T0;
        const r = fakeRedis(() => now);
        return { kv: redisRestKv({ url: "https://redis.example/", token: "tok", fetch: r.fetch }), tick: (ms) => void (now += ms) };
      },
    ],
  ];
}

describe.each(kvs())("%s", (_, make) => {
  it("gets, sets, deletes and expires", async () => {
    const { kv, tick } = make();
    expect(await kv.get("a")).toBeUndefined();
    await kv.set("a", "1");
    await kv.set("b", "2", 1000);
    expect([await kv.get("a"), await kv.get("b")]).toEqual(["1", "2"]);
    tick(1000);
    expect(await kv.get("b")).toBeUndefined();
    await kv.delete("a");
    expect(await kv.get("a")).toBeUndefined();
  });

  it("counts atomically from zero and forgets the count when it expires", async () => {
    const { kv, tick } = make();
    expect(await kv.incr("n", 1, 500)).toBe(1);
    expect(await kv.incr("n", 41, 500)).toBe(42);
    tick(500);
    expect(await kv.incr("n", 1, 500)).toBe(1);
  });

  it("limits a user per minute window, then lets them through in the next one", async () => {
    const { kv } = make();
    const l = kvLimiter(kv, { userPerMinute: 2, tenantPerMinute: 100 });
    expect(await l.check(claims(), T0)).toEqual({ ok: true });
    expect(await l.check(claims(), T0 + 1000)).toEqual({ ok: true });
    expect(await l.check(claims(), T0 + 15_000)).toEqual({ ok: false, reason: "user_rate", retryAfterSeconds: 45 });
    // Another user of the same tenant has their own count.
    expect(await l.check(claims("mihai"), T0 + 15_000)).toEqual({ ok: true });
    expect(await l.check(claims(), T0 + 60_000)).toEqual({ ok: true });
  });

  it("limits a tenant across its users", async () => {
    const { kv } = make();
    const l = kvLimiter(kv, { userPerMinute: 100, tenantPerMinute: 2 });
    await l.check(claims("a"), T0);
    await l.check(claims("b"), T0);
    expect(await l.check(claims("c"), T0)).toMatchObject({ ok: false, reason: "tenant_rate" });
    expect(await l.check(claims("c", "t2"), T0)).toEqual({ ok: true });
  });

  it("stops a tenant at its daily budget until the next UTC day", async () => {
    const { kv, tick } = make();
    const l = kvLimiter(kv, { tenantTokensPerDay: 1000 });
    await l.spend(claims(), 600, T0);
    expect(await l.check(claims(), T0)).toEqual({ ok: true });
    await l.spend(claims("other-user"), 400, T0);
    const refused = await l.check(claims(), T0);
    expect(refused).toEqual({ ok: false, reason: "tenant_budget", retryAfterSeconds: 14 * 3600 });
    tick(14 * 3600_000);
    expect(await l.check(claims(), T0 + 14 * 3600_000)).toEqual({ ok: true });
  });

  it("stores open proposals until they expire", async () => {
    const { kv, tick } = make();
    const store = kvProposals(kv);
    const p = { expires: T0 + 5000, repairsLeft: 1 } as OpenProposal;
    await store.put("p_1", p, T0);
    expect(await store.get("p_1")).toEqual(p);
    tick(5000);
    expect(await store.get("p_1")).toBeUndefined();
    await store.put("p_2", p, T0);
    await store.delete("p_2");
    expect(await store.get("p_2")).toBeUndefined();
  });

  it("escapes key parts, so claims cannot collide by containing the separator", async () => {
    const { kv } = make();
    const l = kvLimiter(kv, { userPerMinute: 1, tenantPerMinute: 100 });
    expect(await l.check({ ...claims(), tenant: "a:b", sub: "c" }, T0)).toEqual({ ok: true });
    expect(await l.check({ ...claims(), tenant: "a", sub: "b:c" }, T0)).toEqual({ ok: true });
  });
});

describe("redisRestKv", () => {
  it("prefixes keys, sends the token, and does not leak response bodies in errors", async () => {
    const r = fakeRedis(() => T0);
    const kv = redisRestKv({ url: "https://redis.example", token: "tok", prefix: "staging:", fetch: r.fetch });
    await kv.set("x", "1");
    expect([...r.db.keys()]).toEqual(["staging:x"]);
    expect(r.calls[0]).toMatchObject({ url: "https://redis.example", auth: "Bearer tok" });
    const bad = redisRestKv({ url: "https://redis.example", token: "wrong", fetch: r.fetch });
    await expect(bad.get("x")).rejects.toThrow(/^redis REST call failed with 401$/);
  });
});

describe("kvFromEnv", () => {
  it("reads Bisque's names first, then Upstash's and Vercel's, and refuses half a pair", () => {
    expect(kvFromEnv({})).toBeUndefined();
    expect(kvFromEnv({ KV_REST_API_URL: "https://x", KV_REST_API_TOKEN: "t" })).toBeDefined();
    expect(kvFromEnv({ UPSTASH_REDIS_REST_URL: "https://x", UPSTASH_REDIS_REST_TOKEN: "t" })).toBeDefined();
    expect(() => kvFromEnv({ BISQUE_REDIS_REST_URL: "https://x" })).toThrow(/both/);
  });
});

describe("conductor instances sharing a store", () => {
  it("serve a contract pushed to another instance, share limits, and carry a repair across", async () => {
    const kv = memoryKv();
    const apps = [{ app: "4caster", secretKey: "sk", allowedOrigins: [] }];
    const instance = () =>
      createConductorApp({
        registry: kvRegistry(apps, kv),
        proposals: kvProposals(kv),
        limiter: kvLimiter(kv, { userPerMinute: 3 }),
        model: new ScriptedProvider(() => [toolUse("propose_spec", { draft: sankeyDraft })]),
        usage: memoryUsage(),
      });
    const a = instance();
    const b = instance();
    const manifest = toManifest(contract);
    const hash = await contractHash(manifest);
    const pushed = await a.request("/v1/apps/4caster/contracts", {
      method: "POST",
      headers: { authorization: "Bearer sk", "content-type": "application/json" },
      body: JSON.stringify({ manifest, review: { contractHash: hash, signer: "dev", signedAt: "2026-11-13" } }),
    });
    expect(pushed.status).toBe(200);

    const token = await signToken({ app: "4caster", tenant: "stv", sub: "ana", role: "member" }, "sk");
    const post = (app: typeof a, path: string, body: unknown) =>
      app.request(path, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    const propose = (app: typeof a) =>
      post(app, "/v1/propose", {
        prompt: "sankey",
        context: { page: "/", slot: "month.below-table", locale: "en", values: { month: "2026-10-01" } },
        contract: { app: "4caster", version: manifest.version, hash },
      });

    const first = await propose(b);
    expect(first.status).toBe(200);
    const { proposalId } = await first.json();
    const empty = {
      proposal: proposalId,
      valid: true,
      rows: "0",
      distinct: { "key_accounts.name": "0", "products.name": "0" },
      nullShare: { value: 0 },
      otherBucket: "applied",
      truncated: false,
      renderErrors: ["empty"],
    };
    expect(await (await post(a, `/v1/proposals/${proposalId}/diagnostics`, empty)).json()).toMatchObject({ type: "proposal", repaired: true });
    // Three requests so far (propose, repair, and this one) use up the shared limit of three…
    expect((await propose(a)).status).toBe(200);
    // …so the next is refused on either instance.
    expect((await propose(b)).status).toBe(429);
  });
});
