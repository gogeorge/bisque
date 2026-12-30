import { ENV } from "@bisquejs/core";
import { Hono } from "hono";
import { AnthropicProvider } from "./src/anthropic";
import { createConductorApp } from "./src/app";
import { appsFromEnv, limiterFromEnv } from "./src/env";
import { memoryRegistry } from "./src/registry";

/**
 * The conductor as a Vercel Function. Its configuration is src/serve.ts's, without
 * the files: a function's disk doesn't outlive its instance, so usage goes to
 * the runtime logs. Pushed contracts, open proposals and limit counts stay in
 * one instance's memory, so a new instance needs another `bisque push`, and
 * limits are enforced per instance. Durable versions go behind ContractRegistry,
 * ProposalStore and Limiter.
 */
const configured = !!(process.env.BISQUE_APPS || (process.env.BISQUE_APP && process.env[ENV.secretKey]));

export default configured
  ? createConductorApp({
      registry: memoryRegistry(appsFromEnv()),
      model: new AnthropicProvider({ model: process.env[ENV.model] }),
      usage: { record: async (e) => console.log(JSON.stringify(e)) },
      limiter: limiterFromEnv(),
    })
  : notConfigured();

/** A deployment with no app set, like the public site's, says so instead of crashing on every request. */
function notConfigured() {
  const app = new Hono();
  app.all("*", (c) => c.json({ error: { code: "not_configured", message: `No conductor runs here. Set BISQUE_APPS, or BISQUE_APP and ${ENV.secretKey}.` } }, 503));
  return app;
}
