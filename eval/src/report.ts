import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { UsageEvent } from "@bisque/conductor";
import type { CaseResult } from "./harness";

export type SavedRun = {
  provider: string;
  at: string;
  results: CaseResult[];
  usage: UsageEvent[];
  h3: { recordHits: { channel: string; canary: string }[]; sharedSeen: number; requests: number };
};

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "—");
function quantile(xs: number[], q: number): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

/** What makes a run fail outright. An unexpected outcome alone does not: the model varies, and the report shows those. */
export function runFailures(run: SavedRun): string[] {
  const failures = run.h3.recordHits.map((h) => `record canary ${h.canary} in ${h.channel}`);
  const modelErrors = run.usage.filter((u) => u.kind === "model_error").length;
  if (modelErrors) failures.push(`${modelErrors} failed model call(s)`);
  return failures;
}

/** Latency, tokens per call type (Table 2), H1 fit and H3 custody for one run. */
export function summarize(run: SavedRun): string[] {
  const r = run.results;
  const lines = [`run ${run.at} · provider ${run.provider} · ${r.length} cases`];
  const fit = r.filter((x) => x.level === "L1" || x.level === "L2").length;
  lines.push(
    `H1  satisfiable at L1+L2: ${pct(fit, r.length)}   expected outcome: ${pct(r.filter((x) => x.expected).length, r.length)}   host-valid proposals: ${pct(r.filter((x) => x.hostValid).length, r.filter((x) => x.outcome === "proposal" || x.outcome === "automation").length)}`,
  );
  const checked = r.filter((x) => x.correct !== undefined);
  if (checked.length) {
    lines.push(
      `H2  correct answers: ${checked.filter((x) => x.correct).length}/${checked.length} (${pct(checked.filter((x) => x.correct).length, checked.length)}) of proposals checked against a reference query (same values; names, order and extra columns ignored)`,
    );
    for (const x of checked.filter((y) => !y.correct)) lines.push(`    ✗ ${x.id} "${x.prompt}": ${x.wrong}`);
  }
  lines.push(`H3  record canaries in Bisque-bound traffic: ${run.h3.recordHits.length} (across ${run.h3.requests} requests)   shared values seen: ${run.h3.sharedSeen}`);
  for (const h of run.h3.recordHits.slice(0, 5)) lines.push(`    ✗ ${h.canary} in ${h.channel}`);
  const lat = r.map((x) => x.latencyMs);
  lines.push(`latency per request p50 ${quantile(lat, 0.5)} ms · p95 ${quantile(lat, 0.95)} ms`);
  const calls = run.usage.filter((u): u is Extract<UsageEvent, { kind: "model_call" }> => u.kind === "model_call");
  for (const type of ["spec", "refine", "repair"] as const) {
    const xs = calls.filter((c) => c.callType === type);
    if (!xs.length) continue;
    const avg = (f: (c: (typeof xs)[number]) => number) => Math.round(xs.reduce((a, c) => a + f(c), 0) / xs.length);
    lines.push(
      `tokens ${type.padEnd(6)} ×${String(xs.length).padEnd(3)} in ${avg((c) => c.input)} · out ${avg((c) => c.output)} · cache read ${avg((c) => c.cacheRead)} · model p50 ${quantile(
        xs.map((c) => c.latencyMs),
        0.5,
      )} ms`,
    );
  }
  const modelErrors = run.usage.filter((u) => u.kind === "model_error").length;
  if (modelErrors) lines.push(`model errors ${modelErrors}`);
  const ceilings = run.usage.filter((u) => u.kind === "ceiling");
  if (ceilings.length) lines.push(`ceilings ${ceilings.map((c) => (c as { capability: string }).capability).join(", ")}`);
  for (const x of r.filter((y) => !y.expected))
    lines.push(`  ✗ ${x.id}: got ${x.outcome}${x.component ? ` (${x.component})` : ""}${x.message ? `: ${x.message.slice(0, 80)}` : ""}`);
  return lines;
}

export const RESULTS_DIR = fileURLToPath(new URL("../results", import.meta.url));

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = readdirSync(RESULTS_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort();
  const file = process.argv[2] ?? files.at(-1);
  if (!file) {
    console.error("no runs in eval/results; run `pnpm --filter @bisque/eval corpus` first");
    process.exit(1);
  }
  console.log(summarize(JSON.parse(readFileSync(join(RESULTS_DIR, file.replace(/^.*\//, "")), "utf8"))).join("\n"));
}
