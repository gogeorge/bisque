import { ENV } from "@bisque/core";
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

export function limiterFromEnv() {
  return memoryLimiter({
    ...withValue("userPerMinute", positiveInt("BISQUE_LIMIT_USER_PER_MINUTE")),
    ...withValue("tenantPerMinute", positiveInt("BISQUE_LIMIT_TENANT_PER_MINUTE")),
    ...withValue("tenantTokensPerDay", positiveInt("BISQUE_LIMIT_TENANT_TOKENS_PER_DAY")),
  });
}
