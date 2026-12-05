import { describe, expect, it } from "vitest";
import type { UsageEvent } from "@crasi/bisque-conductor";
import { runCorpus, scriptedProvider, seedCanaries } from "../src";
import { runFailures, summarize, type SavedRun } from "../src/report";

const run = (over: Partial<SavedRun> = {}): SavedRun => ({
  provider: "test",
  at: "2026-11-03T03:00:00.000Z",
  results: [],
  usage: [],
  h3: { recordHits: [], sharedSeen: 0, requests: 0 },
  ...over,
});

describe("corpus run failures", () => {
  it("passes a clean run, even with an unexpected outcome", () => {
    const results = [{ id: "a1", prompt: "x", level: "L1", outcome: "limit", expected: false, latencyMs: 1 }] as SavedRun["results"];
    expect(runFailures(run({ results }))).toEqual([]);
  });

  it("fails on a custody hit", () => {
    expect(runFailures(run({ h3: { recordHits: [{ channel: "request", canary: "CANARY-1" }], sharedSeen: 0, requests: 1 } }))).toEqual(["record canary CANARY-1 in request"]);
  });

  it("fails when the model is down, rather than reporting a green night of error answers", async () => {
    const down = scriptedProvider();
    down.complete = async () => {
      throw new Error("401");
    };
    const { store } = seedCanaries();
    const r = await runCorpus({ provider: down, store });
    const saved = run({ results: r.results, usage: r.usage as UsageEvent[] });
    expect(runFailures(saved)[0]).toMatch(/failed model call/);
    expect(summarize(saved).join("\n")).toMatch(/model errors \d+/);
  });
});
