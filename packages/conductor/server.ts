import { ENV } from "@bisque/core";
import { AnthropicProvider } from "./src/anthropic";
import { createConductorApp } from "./src/app";
import { appsFromEnv, kvFromEnv, limiterFromEnv } from "./src/env";
import { kvProposals, kvRegistry } from "./src/kv";
import { memoryRegistry } from "./src/registry";

/**
 * The conductor as a Vercel Function. Its configuration is src/serve.ts's, without
 * the files: a function's disk doesn't outlive its instance, so usage goes to
 * the runtime logs.
 *
 * With a Redis over REST in the environment (Upstash, or Vercel's Redis
 * integration; see kvFromEnv), pushed contracts, open proposals and limit
 * counts live there and every instance shares them. Without one they stay in
 * one instance's memory, so a new instance needs another `bisque push` and
 * limits are enforced per instance.
 */
const kv = kvFromEnv();
const apps = appsFromEnv();

export default createConductorApp({
  registry: kv ? kvRegistry(apps, kv) : memoryRegistry(apps),
  model: new AnthropicProvider({ model: process.env[ENV.model] }),
  usage: { record: async (e) => console.log(JSON.stringify(e)) },
  limiter: limiterFromEnv(kv),
  ...(kv ? { proposals: kvProposals(kv) } : {}),
});
