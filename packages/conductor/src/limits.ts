import type { TokenClaims } from "@bisque/core";

export type LimitReason = "user_rate" | "tenant_rate" | "tenant_budget";
export type LimitDecision = { ok: true } | { ok: false; reason: LimitReason; retryAfterSeconds: number };

/**
 * What stands between a session token and the model bill. The conductor asks
 * before every request that may call the model, and reports the tokens each
 * call spent. Implement this over a shared store to limit across instances.
 */
export interface Limiter {
  check(claims: TokenClaims, now: number): LimitDecision | Promise<LimitDecision>;
  spend(claims: TokenClaims, tokens: number, now: number): void | Promise<void>;
}

export type LimitOptions = {
  /** Requests per minute for one user. */
  userPerMinute?: number;
  /** Requests per minute for one tenant, across its users. */
  tenantPerMinute?: number;
  /** Tokens per UTC day for one tenant. */
  tenantTokensPerDay?: number;
};

export const DEFAULT_LIMITS: Required<LimitOptions> = { userPerMinute: 20, tenantPerMinute: 120, tenantTokensPerDay: 5_000_000 };

/**
 * Limits for every tenant, or a function from the token's claims to the
 * limits for that tenant: a large customer's plan allows more than a trial's.
 * The function runs on every check, so keep it a lookup (a map of plans by
 * tenant, refreshed elsewhere), not a database call. Missing keys use the defaults.
 */
export type LimitsFor = LimitOptions | ((claims: TokenClaims) => LimitOptions);
const limitsOf = (l: LimitsFor, claims: TokenClaims): Required<LimitOptions> => ({ ...DEFAULT_LIMITS, ...(typeof l === "function" ? l(claims) : l) });

const MINUTE = 60_000;
const DAY = 86_400_000;
const MAX_TRACKED_KEYS = 10_000;

/** Per-process limits: each instance of the conductor counts on its own. */
export function memoryLimiter(opts: LimitsFor = {}): Limiter {
  const hits = new Map<string, number[]>();
  const spent = new Map<string, { day: number; tokens: number }>();

  const recent = (key: string, now: number) => (hits.get(key) ?? []).filter((t) => now - t < MINUTE);
  const prune = (now: number) => {
    if (hits.size > MAX_TRACKED_KEYS) for (const [k, ts] of hits) if (!ts.some((t) => now - t < MINUTE)) hits.delete(k);
    const day = Math.floor(now / DAY);
    if (spent.size > MAX_TRACKED_KEYS) for (const [k, s] of spent) if (s.day !== day) spent.delete(k);
  };
  const retryAfter = (ts: number[], now: number) => Math.max(1, Math.ceil((ts[0] + MINUTE - now) / 1000));

  return {
    check(claims, now) {
      const o = limitsOf(opts, claims);
      prune(now);
      const tenantKey = `${claims.app}/${claims.tenant}`;
      const day = Math.floor(now / DAY);
      const budget = spent.get(tenantKey);
      if (budget?.day === day && budget.tokens >= o.tenantTokensPerDay) return { ok: false, reason: "tenant_budget", retryAfterSeconds: Math.ceil(((day + 1) * DAY - now) / 1000) };
      const userKey = `${tenantKey}/${claims.sub}`;
      const user = recent(userKey, now);
      if (user.length >= o.userPerMinute) return { ok: false, reason: "user_rate", retryAfterSeconds: retryAfter(user, now) };
      const tenant = recent(tenantKey, now);
      if (tenant.length >= o.tenantPerMinute) return { ok: false, reason: "tenant_rate", retryAfterSeconds: retryAfter(tenant, now) };
      hits.set(userKey, [...user, now]);
      hits.set(tenantKey, [...tenant, now]);
      return { ok: true };
    },
    spend(claims, tokens, now) {
      const key = `${claims.app}/${claims.tenant}`;
      const day = Math.floor(now / DAY);
      const s = spent.get(key);
      spent.set(key, { day, tokens: (s?.day === day ? s.tokens : 0) + tokens });
    },
  };
}

export { limitsOf };
