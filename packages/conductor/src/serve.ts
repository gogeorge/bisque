import { serve } from "@hono/node-server";
import { ENV, PRODUCT } from "@bisque/core";
import { AnthropicProvider } from "./anthropic";
import { createConductorApp } from "./app";
import { appsFromEnv, kvFromEnv, limiterFromEnv } from "./env";
import { kvProposals, kvRegistry } from "./kv";
import { fileProposals } from "./proposals";
import { fileRegistry } from "./registry";
import { jsonlUsage } from "./usage";

/**
 * Single-node conductor. Configuration:
 *   BISQUE_APPS        JSON array of { app, secretKey, allowedOrigins }, or
 *   BISQUE_APP + BISQUE_SECRET_KEY + BISQUE_ALLOWED_ORIGINS (comma-separated)
 *   BISQUE_MODEL       defaults to claude-opus-5-5
 *   BISQUE_DATA_DIR    where pushed contracts and usage.jsonl live
 *   BISQUE_PROPOSALS_DIR  keeps open proposals in owner-only files here, not in
 *                      memory, so they survive a restart. They hold user prompts
 *                      until they expire.
 *   BISQUE_LIMIT_USER_PER_MINUTE, BISQUE_LIMIT_TENANT_PER_MINUTE,
 *   BISQUE_LIMIT_TENANT_TOKENS_PER_DAY  override the limits in DEFAULT_LIMITS
 *   BISQUE_PREVIOUS_SECRET_KEYS, BISQUE_PUSH_KEY  key rotation and a separate push key
 *   BISQUE_REDIS_REST_URL + BISQUE_REDIS_REST_TOKEN (or UPSTASH_REDIS_REST_*, KV_REST_API_*)
 *                      keep contracts, open proposals and limits in a shared Redis, for
 *                      several instances; BISQUE_DATA_DIR then only holds usage.jsonl
 *   ANTHROPIC_API_KEY  the conductor's own provider key (decision D2)
 */
const dataDir = process.env.BISQUE_DATA_DIR ?? `.${PRODUCT.slug}-conductor`;
const port = Number(process.env.PORT ?? 8787);
const kv = kvFromEnv();
const apps = appsFromEnv();
const proposals = kv ? kvProposals(kv) : process.env.BISQUE_PROPOSALS_DIR ? fileProposals(process.env.BISQUE_PROPOSALS_DIR) : undefined;
const app = createConductorApp({
  registry: kv ? kvRegistry(apps, kv) : fileRegistry(apps, `${dataDir}/contracts`),
  model: new AnthropicProvider({ model: process.env[ENV.model] }),
  usage: jsonlUsage(`${dataDir}/usage.jsonl`),
  ...(proposals ? { proposals } : {}),
  limiter: limiterFromEnv(kv),
});
serve({ fetch: app.fetch, port });
console.log(`${PRODUCT.name} conductor on http://localhost:${port}`);
