import { ENV } from "@bisque/core";
import { kvLimiter, redisRestKv, type KeyValue } from "./kv";
import type { TokenClaims } from "@bisque/core";
import { memoryLimiter, type LimitOptions } from "./limits";
import type { AppConfig } from "./registry";

export function appsFromEnv(): AppConfig[] {
  if (process.env.BISQUE_APPS) return JSON.parse(process.env.BISQUE_APPS);
  const app = process.env.BISQUE_APP;
  const secretKey = process.env[ENV.secretKey];
  if (!app || !secretKey) throw new Error(`Set BISQUE_APPS, or BISQUE_APP and ${ENV.secretKey}`);
  const list = (name: string) =>
    (process.env[name] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  const previousSecretKeys = list(ENV.previousSecretKeys);
  const pushKey = process.env[ENV.pushKey];
  return [
    {
      app,
      secretKey,
      allowedOrigins: list("BISQUE_ALLOWED_ORIGINS"),
      ...(previousSecretKeys.length ? { previousSecretKeys } : {}),
      ...(pushKey ? { pushKey } : {}),
    },
  ];
}

function positiveInt(name: string): number | undefined {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive whole number`);
  return n;
}

const withValue = <K extends string>(k: K, v: number | undefined) => (v === undefined ? {} : ({ [k]: v } as Record<K, number>));

/** Limits from the environment, counted in `kv` when there is one and in this process otherwise. */
export function limiterFromEnv(kv?: KeyValue) {
  const opts = {
    ...withValue("userPerMinute", positiveInt("BISQUE_LIMIT_USER_PER_MINUTE")),
    ...withValue("tenantPerMinute", positiveInt("BISQUE_LIMIT_TENANT_PER_MINUTE")),
    ...withValue("tenantTokensPerDay", positiveInt("BISQUE_LIMIT_TENANT_TOKENS_PER_DAY")),
  };
  const perTenant = tenantLimitsFromEnv();
  const limits = perTenant ? (c: TokenClaims) => ({ ...opts, ...(perTenant[`${c.app}/${c.tenant}`] ?? perTenant[c.tenant]) }) : opts;
  return kv ? kvLimiter(kv, limits) : memoryLimiter(limits);
}

const LIMIT_KEYS = ["userPerMinute", "tenantPerMinute", "tenantTokensPerDay"] as const;

/**
 * BISQUE_TENANT_LIMITS: limits for named tenants, over the defaults, as JSON keyed by
 * tenant id or "app/tenant": {"bigco": {"tenantPerMinute": 1000, "tenantTokensPerDay": 50000000}}.
 * Checked at start, so a typo fails the deploy instead of quietly applying defaults.
 */
export function tenantLimitsFromEnv(raw = process.env.BISQUE_TENANT_LIMITS): Record<string, LimitOptions> | undefined {
  if (!raw) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("BISQUE_TENANT_LIMITS must be JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("BISQUE_TENANT_LIMITS must be an object keyed by tenant");
  const out: Record<string, LimitOptions> = Object.create(null);
  for (const [tenant, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (!v || typeof v !== "object") throw new Error(`BISQUE_TENANT_LIMITS.${tenant} must be an object`);
    for (const [k, n] of Object.entries(v as Record<string, unknown>))
      if (!(LIMIT_KEYS as readonly string[]).includes(k) || !Number.isInteger(n) || (n as number) <= 0)
        throw new Error(`BISQUE_TENANT_LIMITS.${tenant}.${k}: use ${LIMIT_KEYS.join(", ")}, each a positive whole number`);
    out[tenant] = v as LimitOptions;
  }
  return out;
}

/**
 * A shared Redis over REST, when the environment names one: BISQUE_REDIS_REST_URL
 * and BISQUE_REDIS_REST_TOKEN, or the names Upstash (UPSTASH_REDIS_REST_*) and
 * Vercel's Redis integration (KV_REST_API_*) set. BISQUE_KV_PREFIX namespaces the keys.
 */
export function kvFromEnv(env: Record<string, string | undefined> = process.env): KeyValue | undefined {
  for (const [u, t] of [
    ["BISQUE_REDIS_REST_URL", "BISQUE_REDIS_REST_TOKEN"],
    ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"],
    ["KV_REST_API_URL", "KV_REST_API_TOKEN"],
  ]) {
    const url = env[u];
    const token = env[t];
    if (url && token) return redisRestKv({ url, token, ...(env.BISQUE_KV_PREFIX ? { prefix: env.BISQUE_KV_PREFIX } : {}) });
    if (url || token) throw new Error(`Set both ${u} and ${t}, or neither`);
  }
  return undefined;
}
