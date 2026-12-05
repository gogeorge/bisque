import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ENV } from "@crasi/bisque-core";
import { AnthropicProvider } from "@crasi/bisque-conductor";
import { scanCanaries, seedCanaries } from "./canary";
import { runCorpus, scriptedProvider } from "./harness";
import { RESULTS_DIR, runFailures, summarize, type SavedRun } from "./report";

/**
 * `pnpm --filter @crasi/bisque-eval corpus`: runs the corpus against the real
 * model when ANTHROPIC_API_KEY is set, otherwise the scripted stand-in, on a
 * canary-seeded store, and writes the run to eval/results.
 */
// Picks up ANTHROPIC_API_KEY from the repo root .env (gitignored); variables already set in the shell win.
try {
  process.loadEnvFile(fileURLToPath(new URL("../../.env", import.meta.url)));
} catch {}

const key = process.env.ANTHROPIC_API_KEY;
const provider = key ? new AnthropicProvider({ apiKey: key, model: process.env[ENV.model] }) : scriptedProvider();
const { store, canaries } = seedCanaries();
const run = await runCorpus({ provider, store });
const bodies = run.recorder.bodies();
const saved: SavedRun = {
  provider: run.provider,
  at: run.at,
  results: run.results,
  usage: run.usage,
  h3: { recordHits: scanCanaries(bodies, canaries.record), sharedSeen: scanCanaries(bodies, canaries.shared).length, requests: bodies.length },
};
mkdirSync(RESULTS_DIR, { recursive: true });
const file = join(RESULTS_DIR, `run-${run.at.replace(/[:.]/g, "-")}.json`);
writeFileSync(file, JSON.stringify(saved, null, 2));
console.log(summarize(saved).join("\n"));
console.log(`wrote ${file}`);
const failures = runFailures(saved);
for (const f of failures) console.error(`✗ ${f}`);
process.exit(failures.length ? 1 : 0);
