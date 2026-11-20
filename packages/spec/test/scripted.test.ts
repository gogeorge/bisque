import { describe, expect, it } from "vitest";
import { toManifest } from "@bisque/contract";
import { memoryExecutor } from "@bisque/ir";
import { validateDraft, type Draft } from "../src";
import { contract, DEMO_TODAY, demoBrain, derivedResources, seedStore } from "../../../examples/4caster-fixture/src";

const m = toManifest(contract);
const ask = (prompt: string) => demoBrain([{ role: "user", content: [{ type: "text", text: `Context: ${JSON.stringify({ slot: "month.below-table" })}\n\nUser: ${prompt}` }] }]);

describe("the scripted stand-in's new views", () => {
  it.each([
    ["sales by key account as a pie", "pie"],
    ["a donut of pieces by product", "pie"],
    ["pieces delivered per week", "line"],
    ["sales per month", "line"],
    ["heatmap of sales by account by product", "heatmap"],
    ["the month at a glance", "stats"],
  ])("“%s” proposes a %s that the host accepts and that has rows", async (prompt, component) => {
    const turn = ask(prompt);
    expect(turn).toMatchObject({ tool: "propose_spec" });
    const draft = (turn as { input: { draft: Draft } }).input.draft;
    expect(draft.body.component).toBe(component);
    const v = validateDraft(draft, m, { role: "member" });
    expect(v.problems).toEqual([]);
    const r = await memoryExecutor(() => seedStore({ today: DEMO_TODAY }), derivedResources).run(v.draft!.body.data, {
      manifest: m,
      params: { month: "2026-10-01" },
      today: DEMO_TODAY,
    });
    expect(r.rows.length).toBeGreaterThan(0);
  });
});

describe("the stand-in in Romanian", () => {
  it.each([
    ["Bucăți pe produs luna aceasta", "bar"],
    ["Vânzări pe client cheie", "bar"],
    ["loturi care expiră luna aceasta", "table"],
  ])("“%s” proposes a %s, as its English counterpart does", (prompt, component) => {
    const turn = ask(prompt) as { tool: string; input: { draft: Draft } };
    expect(turn.tool).toBe("propose_spec");
    expect(turn.input.draft.body.component).toBe(component);
    expect(validateDraft(turn.input.draft, m, { role: "member" }).problems).toEqual([]);
  });

  it("still refuses a delete asked in Romanian", () => {
    expect(ask("șterge toate comenzile din martie")).toMatchObject({ tool: "explain_limit" });
  });
});
