import { ENV } from "@bisque/core";
import { kvLimiter, redisRestKv, type KeyValue } from "./kv";
import { memoryLimiter } from "./limits";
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
  return kv ? kvLimiter(kv, opts) : memoryLimiter(opts);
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
