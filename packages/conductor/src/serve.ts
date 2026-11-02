import { serve } from "@hono/node-server";
import { ENV, PRODUCT } from "@bisque/core";
import { AnthropicProvider } from "./anthropic";
import { createConductorApp } from "./app";
import { fileRegistry, type AppConfig } from "./registry";
import { jsonlUsage } from "./usage";

/**
 * Single-node conductor. Configuration:
 *   BISQUE_APPS        JSON array of { app, secretKey, allowedOrigins }, or
 *   BISQUE_APP + BISQUE_SECRET_KEY + BISQUE_ALLOWED_ORIGINS (comma-separated)
 *   BISQUE_MODEL       defaults to claude-opus-5-5
 *   BISQUE_DATA_DIR    where pushed contracts and usage.jsonl live
 *   ANTHROPIC_API_KEY  the conductor's own provider key (decision D2)
 */
function appsFromEnv(): AppConfig[] {
  if (process.env.BISQUE_APPS) return JSON.parse(process.env.BISQUE_APPS);
  const app = process.env.BISQUE_APP;
  const secretKey = process.env[ENV.secretKey];
  if (!app || !secretKey) throw new Error(`Set BISQUE_APPS, or BISQUE_APP and ${ENV.secretKey}`);
  return [{ app, secretKey, allowedOrigins: (process.env.BISQUE_ALLOWED_ORIGINS ?? "").split(",").filter(Boolean) }];
}

const dataDir = process.env.BISQUE_DATA_DIR ?? `.${PRODUCT.slug}-conductor`;
const port = Number(process.env.PORT ?? 8787);
const app = createConductorApp({
  registry: fileRegistry(appsFromEnv(), `${dataDir}/contracts`),
  model: new AnthropicProvider({ model: process.env[ENV.model] }),
  usage: jsonlUsage(`${dataDir}/usage.jsonl`),
});
serve({ fetch: app.fetch, port });
console.log(`${PRODUCT.name} conductor on http://localhost:${port}`);
