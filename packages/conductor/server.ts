import { ENV } from "@crasi/bisque-core";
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
export default createConductorApp({
  registry: memoryRegistry(appsFromEnv()),
  model: new AnthropicProvider({ model: process.env[ENV.model] }),
  usage: { record: async (e) => console.log(JSON.stringify(e)) },
  limiter: limiterFromEnv(),
});
