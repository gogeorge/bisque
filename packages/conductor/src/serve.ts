import { serve } from "@hono/node-server";
import { ENV, PRODUCT } from "@bisquejs/core";
import { AnthropicProvider } from "./anthropic";
import { createConductorApp } from "./app";
import { appsFromEnv, limiterFromEnv } from "./env";
import { fileProposals } from "./proposals";
import { fileRegistry } from "./registry";
import { jsonlUsage } from "./usage";

/**
 * Single-node conductor. Configuration:
 *   BISQUE_APPS        JSON array of { app, secretKey, allowedOrigins }, or
 *   BISQUE_APP + BISQUE_SECRET_KEY + BISQUE_ALLOWED_ORIGINS (comma-separated)
 *   BISQUE_MODEL       a model id, or haiku, sonnet, opus (the default) or fable
 *   BISQUE_DATA_DIR    where pushed contracts and usage.jsonl live
 *   BISQUE_PROPOSALS_DIR  keeps open proposals in owner-only files here, not in
 *                      memory, so they survive a restart. They hold user prompts
 *                      until they expire.
 *   BISQUE_LIMIT_USER_PER_MINUTE, BISQUE_LIMIT_TENANT_PER_MINUTE,
 *   BISQUE_LIMIT_TENANT_TOKENS_PER_DAY  override the limits in DEFAULT_LIMITS
 *   ANTHROPIC_API_KEY  the conductor's own provider key (decision D2)
 */
const dataDir = process.env.BISQUE_DATA_DIR ?? `.${PRODUCT.slug}-conductor`;
const port = Number(process.env.PORT ?? 8787);
const app = createConductorApp({
  registry: fileRegistry(appsFromEnv(), `${dataDir}/contracts`),
  model: new AnthropicProvider({ model: process.env[ENV.model] }),
  usage: jsonlUsage(`${dataDir}/usage.jsonl`),
  ...(process.env.BISQUE_PROPOSALS_DIR ? { proposals: fileProposals(process.env.BISQUE_PROPOSALS_DIR) } : {}),
  limiter: limiterFromEnv(),
});
serve({ fetch: app.fetch, port });
console.log(`${PRODUCT.name} conductor on http://localhost:${port}`);
