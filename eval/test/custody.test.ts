import { describe, expect, it } from "vitest";
import { DiagnosticsSchema } from "@crasi/bisque-spec";
import { CORPUS, runCorpus, scanCanaries, scriptedProvider, seedCanaries } from "../src";

/**
 * M5 / H3: a CI test that fails if any conductor-bound request, or anything
 * the conductor sends to or receives from the model, contains a record
 * canary (Invariant 1).
 */
describe("H3 custody on the 4caster corpus", async () => {
  const { store, canaries } = seedCanaries();
  const run = await runCorpus({ provider: scriptedProvider(), store });
  const bodies = run.recorder.bodies();

  it("runs the corpus end to end", () => {
    expect(run.results).toHaveLength(CORPUS.length);
    const wrong = run.results.filter((r) => !r.expected).map((r) => `${r.id}: ${r.outcome} ${r.component ?? ""}`);
    expect(wrong).toEqual([]);
    expect(run.results.filter((r) => r.outcome === "proposal" || r.outcome === "automation").every((r) => r.hostValid)).toBe(true);
    expect(run.results.filter((r) => r.outcome === "automation").map((r) => r.id)).toEqual(expect.arrayContaining(["auto-expiring", "auto-workflow"]));
  });

  it("H3 = 0: no record canary reaches the conductor or the model", () => {
    expect(bodies.some((b) => b.channel.startsWith("model.request"))).toBe(true);
    expect(bodies.some((b) => b.channel.includes("/diagnostics"))).toBe(true);
    expect(scanCanaries(bodies, canaries.record)).toEqual([]);
  });

  it("the scan is not vacuous: canaries are in the store, and shared values do travel", () => {
    const local = JSON.stringify(store);
    for (const c of canaries.record) expect(local).toContain(c);
    // key_accounts.name is values: "share", so its canaries are expected in traffic.
    expect(scanCanaries(bodies, canaries.shared).length).toBeGreaterThan(0);
    // A canary a tester types is caught by the same scan (H3b is measured, not prevented).
    expect(scanCanaries([{ channel: "x", body: `please chart ${canaries.record[0]}` }], canaries.record)).toHaveLength(1);
  });

  it("render diagnostics carry buckets only", () => {
    for (const b of bodies.filter((x) => x.channel.includes("/diagnostics"))) {
      const d = DiagnosticsSchema.parse(JSON.parse(b.body));
      expect(Object.keys(d).sort()).toEqual(["distinct", "nullShare", "otherBucket", "proposal", "renderErrors", "rows", "truncated", "valid"]);
    }
  });

  it("logs tokens and latency per call type, without prompt text", () => {
    const calls = run.usage.filter((u) => u.kind === "model_call");
    expect(calls.length).toBeGreaterThan(0);
    expect(new Set(calls.map((c) => (c as { callType: string }).callType))).toContain("refine");
    expect(JSON.stringify(run.usage)).not.toContain("sankey");
  });
});
