import { DEFAULT_LIMITS, type LimitOptions, type Limiter } from "./limits";
import type { OpenProposal, ProposalStore } from "./proposals";
import { type AppConfig, type ContractRegistry, memoryRegistry, type StoredContract } from "./registry";

/**
 * The little a shared store must do for the conductor to run on several
 * instances (serverless functions, mostly): plain strings with an optional
 * expiry, and an atomic counter. Redis does all of it, and so does any
 * database with a TTL index. `redisRestKv` speaks the REST dialect Upstash
 * and Vercel's Redis integrations offer, so it needs no driver.
 */
export interface KeyValue {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string, ttlMs?: number): Promise<void>;
  delete(key: string): Promise<void>;
  /** Adds `by` and returns the new total; a missing key counts from 0. The key expires `ttlMs` after this call. */
  incr(key: string, by: number, ttlMs: number): Promise<number>;
}

/** In-process, for tests and a single instance. Expired keys are dropped as they are read. */
export function memoryKv(clock: () => number = Date.now): KeyValue {
  const m = new Map<string, { v: string; exp?: number }>();
  const live = (k: string) => {
    const e = m.get(k);
    if (e?.exp !== undefined && e.exp <= clock()) {
      m.delete(k);
      return undefined;
    }
    return e;
  };
  return {
    get: async (k) => live(k)?.v,
    set: async (k, v, ttl) => void m.set(k, { v, ...(ttl ? { exp: clock() + ttl } : {}) }),
    delete: async (k) => void m.delete(k),
    async incr(k, by, ttl) {
      const n = Number(live(k)?.v ?? 0) + by;
      m.set(k, { v: String(n), exp: clock() + ttl });
      return n;
    },
  };
}

export type RedisRestOptions = {
  /** e.g. https://eu1-example.upstash.io */
  url: string;
  token: string;
  /** Prepended to every key, so one database can serve several deployments. Default `bisque:`. */
  prefix?: string;
  fetch?: typeof fetch;
};

/** Redis over HTTPS: one POST per call, commands as JSON arrays. */
export function redisRestKv(o: RedisRestOptions): KeyValue {
  const base = o.url.replace(/\/$/, "");
  const prefix = o.prefix ?? "bisque:";
  const f = o.fetch ?? fetch;
  const call = async (path: string, body: unknown): Promise<unknown> => {
    const res = await f(`${base}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${o.token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    // The body may echo the command, and with it a user's prompt; only the status leaves this function.
    if (!res.ok) throw new Error(`redis REST call failed with ${res.status}`);
    return res.json();
  };
  const one = async (cmd: (string | number)[]) => {
    const r = (await call("", cmd)) as { result?: unknown; error?: string };
    if (r.error !== undefined) throw new Error("redis REST command failed");
    return r.result;
  };
  return {
    async get(k) {
      const v = await one(["GET", prefix + k]);
      return typeof v === "string" ? v : undefined;
    },
    async set(k, v, ttl) {
      await one(ttl ? ["SET", prefix + k, v, "PX", Math.max(1, Math.ceil(ttl))] : ["SET", prefix + k, v]);
    },
    async delete(k) {
      await one(["DEL", prefix + k]);
    },
    async incr(k, by, ttl) {
      const r = (await call("/pipeline", [
        ["INCRBY", prefix + k, Math.round(by)],
        ["PEXPIRE", prefix + k, Math.max(1, Math.ceil(ttl))],
      ])) as { result?: unknown; error?: string }[];
      if (!Array.isArray(r) || r.some((x) => x.error !== undefined)) throw new Error("redis REST command failed");
      return Number(r[0].result);
    },
  };
}

/** Key parts come from token claims and URLs, so each is escaped before it is joined. */
const key = (...parts: (string | number)[]) => parts.map((p) => encodeURIComponent(String(p))).join(":");

/**
 * Pushed contracts in a shared store, so a new instance serves what an old
 * one was pushed. Contracts are immutable per hash, so each instance keeps
 * the ones it has read in memory too.
 */
export function kvRegistry(apps: AppConfig[], kv: KeyValue): ContractRegistry {
  const mem = memoryRegistry(apps);
  return {
    app: mem.app,
    apps: mem.apps,
    async get(app, hash) {
      const hit = await mem.get(app, hash);
      if (hit) return hit;
      const raw = await kv.get(key("contract", app, hash));
      if (!raw) return undefined;
      const c = JSON.parse(raw) as StoredContract;
      await mem.put(c);
      return c;
    },
    async put(c) {
      await kv.set(key("contract", c.manifest.app, c.hash), JSON.stringify(c));
      await mem.put(c);
    },
  };
}

/** Open proposals in a shared store; each expires with the proposal, so nothing needs purging. */
export function kvProposals(kv: KeyValue): ProposalStore {
  return {
    async get(id) {
      const raw = await kv.get(key("proposal", id));
      return raw ? (JSON.parse(raw) as OpenProposal) : undefined;
    },
    async put(id, p, now) {
      await kv.set(key("proposal", id), JSON.stringify(p), Math.max(1000, p.expires - now));
    },
    delete: (id) => kv.delete(key("proposal", id)),
  };
}

const MINUTE = 60_000;
const DAY = 86_400_000;

/**
 * Limits counted in a shared store, so they hold across instances. Rates use
 * fixed one-minute windows rather than memoryLimiter's sliding one: one
 * counter per window is a single atomic call, at the price of letting up to
 * twice the rate through across a window boundary. A refused request still
 * counts toward its window.
 */
export function kvLimiter(kv: KeyValue, opts: LimitOptions = {}): Limiter {
  const o = { ...DEFAULT_LIMITS, ...opts };
  return {
    async check(claims, now) {
      const day = Math.floor(now / DAY);
      const spent = Number((await kv.get(key("budget", claims.app, claims.tenant, day))) ?? 0);
      if (spent >= o.tenantTokensPerDay) return { ok: false, reason: "tenant_budget", retryAfterSeconds: Math.ceil(((day + 1) * DAY - now) / 1000) };
      const minute = Math.floor(now / MINUTE);
      const retryAfterSeconds = Math.max(1, Math.ceil(((minute + 1) * MINUTE - now) / 1000));
      const user = await kv.incr(key("rate", claims.app, claims.tenant, claims.sub, minute), 1, 2 * MINUTE);
      if (user > o.userPerMinute) return { ok: false, reason: "user_rate", retryAfterSeconds };
      const tenant = await kv.incr(key("rate", claims.app, claims.tenant, minute), 1, 2 * MINUTE);
      if (tenant > o.tenantPerMinute) return { ok: false, reason: "tenant_rate", retryAfterSeconds };
      return { ok: true };
    },
    async spend(claims, tokens, now) {
      await kv.incr(key("budget", claims.app, claims.tenant, Math.floor(now / DAY)), tokens, 2 * DAY);
    },
  };
}
