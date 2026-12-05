import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createServer } from "vite";
import { ENV, PRODUCT } from "@crasi/bisque-core";
import { contractHash, toManifest } from "@crasi/bisque-contract";
import { AnthropicProvider, createConductorApp, jsonlUsage, memoryRegistry, ScriptedProvider, toolUse, type ModelBlock } from "@crasi/bisque-conductor";
import { contract, demoBrain } from "@crasi/bisque-fixture-4caster";

/**
 * Runs the two sides of the custody boundary on one machine:
 * - the conductor, a separate HTTP service on :8787 (Bisque cloud's role);
 * - the host app on :5173, whose dev server also plays the host's own
 *   backend: it holds the secret key and serves the token route.
 * With ANTHROPIC_API_KEY set, the conductor calls the real model; without
 * it, the scripted stand-in from the fixture answers.
 */
// Picks up ANTHROPIC_API_KEY from the repo root .env (gitignored); variables already set in the shell win.
try {
  process.loadEnvFile(fileURLToPath(new URL("../../../.env", import.meta.url)));
} catch {}

const HOST_PORT = Number(process.env.PORT ?? 5173);
const CONDUCTOR_PORT = Number(process.env.CONDUCTOR_PORT ?? 8787);
const secret = process.env[ENV.secretKey] ?? `sk_demo_${randomBytes(12).toString("hex")}`;
process.env[ENV.secretKey] = secret;
process.env[`${PRODUCT.envPrefix}APP`] = contract.app;

const key = process.env.ANTHROPIC_API_KEY;
const model = key
  ? new AnthropicProvider({ apiKey: key, model: process.env[ENV.model] })
  : new ScriptedProvider((req): ModelBlock[] => {
      const turn = demoBrain(req.messages as never);
      return "text" in turn ? [{ type: "text", text: turn.text }] : [toolUse(turn.tool, turn.input)];
    });
const modelLabel = key ? (model as AnthropicProvider).model : "scripted stand-in";

const conductor = createConductorApp({
  // Every end-to-end test signs in as the same user, which would trip the per-user limit under --repeat-each.
  ...(process.env.DEMO_NO_LIMITS ? { limiter: false as const } : {}),
  registry: memoryRegistry([{ app: contract.app, secretKey: secret, allowedOrigins: [`http://localhost:${HOST_PORT}`, `http://127.0.0.1:${HOST_PORT}`] }]),
  model,
  usage: jsonlUsage(fileURLToPath(new URL("../.bisque-data/usage.jsonl", import.meta.url))),
});
serve({ fetch: conductor.fetch, port: CONDUCTOR_PORT });

// `bisque push`, in-process: names and schemas only.
const manifest = toManifest(contract);
const pushed = await conductor.request(`/v1/apps/${contract.app}/contracts`, {
  method: "POST",
  headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
  body: JSON.stringify({ manifest, review: { contractHash: await contractHash(manifest), signer: "demo (fixture contract)", signedAt: new Date().toISOString() } }),
});
if (!pushed.ok) throw new Error(`push failed: ${pushed.status} ${await pushed.text()}`);

const vite = await createServer({
  configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
  server: { port: HOST_PORT, strictPort: true },
  define: {
    __CONDUCTOR_URL__: JSON.stringify(`http://localhost:${CONDUCTOR_PORT}`),
    __MODEL_LABEL__: JSON.stringify(modelLabel),
  },
});
await vite.listen();
console.log(`${PRODUCT.name} conductor  http://localhost:${CONDUCTOR_PORT}  (model: ${modelLabel})`);
console.log(`4caster demo        http://localhost:${HOST_PORT}`);
console.log(`playground         http://localhost:${HOST_PORT}/playground.html`);
