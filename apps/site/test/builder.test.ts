import { describe, expect, it } from "vitest";
import { sharedFieldKeys, toManifest } from "@bisquejs/contract";
import { memoryExecutor } from "@bisquejs/ir";
import { validateDraft, type Spec } from "@bisquejs/spec";
import { sampleDates, sampleRows } from "../src/builder/data";
import { blankField, buildContract, checkModel, contractCode, emptyModel, sampleModel } from "../src/builder/model";
import { defaultView, FERNHILL_PRESETS, presetsFor, toDraft } from "../src/builder/view";

const now = new Date("2026-11-10T09:00:00Z");

describe("the contract form", () => {
  it("builds the sample and an empty start with the real defineBisque", () => {
    const sample = buildContract(sampleModel());
    expect(sample.ok).toBe(true);
    if (!sample.ok) return;
    const m = toManifest(sample.contract);
    expect(Object.keys(m.resources)).toEqual(["accounts", "products", "orders"]);
    expect(m.resources.orders.fields.account_id.ref).toBe("accounts");
    expect(sharedFieldKeys(m)).toEqual(["accounts.name"]);
    expect(m.intents["price.set"]).toMatchObject({ policy: "confirm", money: true });
    expect(buildContract(emptyModel()).ok).toBe(true);
  });

  it("points at the input that is wrong", () => {
    const m = sampleModel();
    m.resources[2].fields.push(blankField({ name: "Bad Name" }), blankField({ name: "status", type: "choice", options: "open" }));
    m.intents[1].policy = "toast-undo";
    const issues = checkModel(m);
    expect(issues["resources.2.fields.5.name"]).toMatch(/Lowercase/);
    expect(issues["resources.2.fields.6.options"]).toMatch(/at least two/);
    expect(issues["intents.1.policy"]).toMatch(/has to ask first/);
    expect(buildContract(m)).toMatchObject({ ok: false });
  });

  it("writes the config file a team would commit", () => {
    const code = contractCode(sampleModel());
    expect(code).toContain('account_id: ref("accounts"),');
    expect(code).toContain('revenue: z.number().meta({ label: "revenue", unit: "USD" }),');
    expect(code).toContain('values: { name: "share" },');
    expect(code).toContain('"price.set": {');
    expect(code).toContain("money: true,");
  });
});

describe("sample data and the view form", () => {
  const model = sampleModel();
  const built = buildContract(model);
  if (!built.ok) throw new Error(built.message);
  const manifest = toManifest(built.contract);
  const rows = sampleRows(model, now);
  const executor = memoryExecutor(() => rows as never);

  it("makes rows that fit the contract, with links that resolve", () => {
    expect(rows.orders.length).toBe(80);
    const accounts = new Set(rows.accounts.map((r) => r.id));
    expect(rows.orders.every((o) => accounts.has(o.account_id as string))).toBe(true);
    expect(new Set(rows.orders.map((o) => o.month))).toEqual(new Set(sampleDates(now).months));
    // Links cross: each account buys several products, not one each.
    expect(new Set(rows.orders.map((o) => `${o.account_id}/${o.product_id}`)).size).toBe(64);
  });

  for (const preset of FERNHILL_PRESETS)
    it(`"${preset.prompt}" passes the host's validator and returns rows`, async () => {
      const v = validateDraft(toDraft(model, preset), manifest, { role: "member" });
      expect(v.problems).toEqual([]);
      const q = await executor.run((v.draft!.body as Spec).data, { manifest, params: { month: sampleDates(now).month }, today: sampleDates(now).today });
      expect(q.rows.length).toBeGreaterThan(0);
    });

  it("keeps only presets the contract can still answer, and has a default for any contract", () => {
    const m = sampleModel();
    m.resources[0].fields = m.resources[0].fields.filter((f) => f.name !== "region");
    expect(presetsFor(m).map((p) => p.prompt)).not.toContain("How many accounts do we have in each region?");
    const empty = emptyModel();
    const e = buildContract(empty);
    if (!e.ok) throw new Error(e.message);
    const d = defaultView(empty);
    expect(validateDraft(toDraft(empty, d), toManifest(e.contract), { role: "member" }).problems).toEqual([]);
  });
});
