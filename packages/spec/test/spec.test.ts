import { describe, expect, it } from "vitest";
import { contract, derivedResources, expiringDraft, sankeyDraft, sankeyRefinedDraft, seedStore, DEMO_TODAY } from "../../../examples/4caster-fixture/src";
import { contractDiff, defineBisque, toManifest, z } from "@bisque/contract";
import { memoryExecutor } from "@bisque/ir";
import {
  adjustables,
  applyAdjustment,
  describeDraft,
  diffDrafts,
  DiagnosticsSchema,
  evalArgs,
  migrateDraft,
  renderDiagnostics,
  repairReason,
  validateDraft,
  type Draft,
} from "../src";

const m = toManifest(contract);
const clone = <T>(x: T): any => structuredClone(x);
const ok = (d: unknown, role = "member") => validateDraft(d, m, { role });

describe("validateDraft", () => {
  it("accepts the reference drafts", () => {
    for (const d of [sankeyDraft, sankeyRefinedDraft, expiringDraft]) {
      const v = ok(d);
      expect(v.problems).toEqual([]);
      expect(v.ok).toBe(true);
    }
  });

  it("M1: rejects an undeclared read, an undeclared join and a missing limit with structured problems", () => {
    const undeclared = clone(sankeyDraft);
    undeclared.manifest.reads = ["sales", "key_accounts"];
    expect(ok(undeclared).problems).toContainEqual(expect.objectContaining({ code: "undeclared_read", path: "body.data" }));

    const badJoin = clone(sankeyDraft);
    badJoin.body.data.join[1] = { on: "month", to: "products" };
    expect(ok(badJoin).problems).toContainEqual(expect.objectContaining({ code: "undeclared_join", path: "body.data.join.1" }));

    const noLimit = clone(sankeyDraft);
    delete noLimit.body.data.limit;
    expect(ok(noLimit).problems).toContainEqual(expect.objectContaining({ path: "body.data.limit" }));
  });

  it("rejects encode columns that the query does not produce", () => {
    const d = clone(sankeyDraft);
    d.body.encode.target = "products.brand";
    expect(ok(d).problems[0]).toMatchObject({ code: "encode", path: "body.encode.target" });
  });

  it("rejects context the slot does not provide", () => {
    const d = clone(sankeyDraft);
    d.placement.slot = "campaigns.side";
    expect(ok(d).problems).toContainEqual(expect.objectContaining({ code: "context" }));
  });

  it("requires every invoked intent in manifest.acts, with known argument names (P3)", () => {
    const d = clone(expiringDraft);
    d.manifest.acts = [];
    expect(ok(d).problems).toContainEqual(expect.objectContaining({ code: "undeclared_act" }));
    const e = clone(expiringDraft);
    e.body.encode.action.args.email = { literal: "x" };
    expect(ok(e).problems).toContainEqual(expect.objectContaining({ path: "body.encode.action.args.email" }));
    const f = clone(expiringDraft);
    f.body.encode.action.intent = "order.deleteAll";
    expect(ok(f).problems).toContainEqual(expect.objectContaining({ code: "unknown_intent" }));
  });

  it("enforces role predicates on reads and intents (P2)", () => {
    const strict = toManifest(defineBisque({ ...contract, roles: { viewer: { reads: ["products", "stock_lots"], intents: [] }, member: {} } }));
    expect(validateDraft(expiringDraft, strict, { role: "viewer" }).problems).toContainEqual(expect.objectContaining({ code: "role_denied" }));
    expect(validateDraft(sankeyDraft, strict, { role: "viewer" }).problems.filter((p) => p.code === "role_denied").length).toBe(2);
  });

  it("rejects HTML, CSS and URLs anywhere in the body (Invariant 7)", () => {
    for (const bad of ["<img src=x onerror=alert(1)>", "see https://evil.example", "url(javascript:alert(1))"]) {
      const d = clone(sankeyDraft);
      d.body.title.en = bad;
      expect(ok(d).problems).toContainEqual(expect.objectContaining({ code: "unsafe_text", path: "body.title.en" }));
    }
  });

  it("rejects automation fields (decision D3)", () => {
    const d = clone(sankeyDraft);
    d.body.schedule = "0 9 * * 1";
    expect(ok(d).problems.map((p) => p.code)).toContain("deferred");
  });

  it("needs a label for pages in the nav slot", () => {
    const d = clone(expiringDraft);
    delete d.placement.label;
    expect(ok(d).problems).toContainEqual(expect.objectContaining({ path: "placement.label" }));
  });
});

describe("describer (Fig. 8b, Invariant 4)", () => {
  it("matches the snapshot for Listing 3", () => {
    const d = describeDraft(sankeyDraft as unknown as Draft, m, { context: { month: "2026-10-01" } });
    expect(d).toMatchInlineSnapshot(`
      {
        "changes": [],
        "checks": [
          "Adds up sales value (RON), not pieces.",
        ],
        "lines": [
          "Sum of sales value (RON) in October 2026, from each key account to each product.",
          "Each flow is labelled with its share of the key account's total.",
          "Products after the top 12 are grouped as Other.",
          "Follows the month tab.",
          "Click an item to open the product's detail panel.",
        ],
        "placed": "below the month table",
        "reads": [
          "sales",
          "key accounts",
          "products",
        ],
        "title": "Sales flow: key account → product",
      }
    `);
  });

  it("describes actions and pages", () => {
    const d = describeDraft(expiringDraft as unknown as Draft, m);
    expect(d.lines[0]).toBe("Sum of pieces and earliest expiry date of stock lots with expiry date within the next 30 days, one row per product.");
    expect(d.changes).toEqual(["Create campaign draft for each selected row (asks you first)"]);
    expect(d.placed).toBe("in the sidebar as “Expiring → drafts”");
  });

  it("diffs a refinement (Flow A, A5)", () => {
    expect(diffDrafts(sankeyDraft as unknown as Draft, sankeyRefinedDraft as unknown as Draft, m)).toEqual([
      "Measure: sales value (RON) → pieces",
      "Filter: + Alder, Brightway",
      "Title: Sales flow: key account → product → Pieces flow: Alder and Brightway → product",
    ]);
  });
});

describe("Adjust panel (I8)", () => {
  it("offers top-N and component switches that stay valid", () => {
    const d = sankeyDraft as unknown as Draft;
    const ids = adjustables(d, m).map((a) => a.id);
    expect(ids).toEqual(["component", "otherBucket", "sankeyLabel", "limit", "order"]);
    const top8 = applyAdjustment(d, "otherBucket", 8);
    expect(top8.body.component === "sankey" && top8.body.otherBucket?.maxTargets).toBe(8);
    const bar = applyAdjustment(d, "component", "bar");
    expect(ok(bar).problems).toEqual([]);
    const back = applyAdjustment(bar, "component", "sankey");
    expect(ok(back).problems).toEqual([]);
    expect(ok(applyAdjustment(d, "component", "table")).problems).toEqual([]);
  });
});

describe("render diagnostics (I1, P1 exception b)", () => {
  const exec = memoryExecutor(() => seedStore(), derivedResources);
  it("carries buckets only, and passes the strict schema", async () => {
    const res = await exec.run(sankeyDraft.body.data as any, { manifest: m, params: { month: "2026-10-01" }, today: DEMO_TODAY });
    const diag = renderDiagnostics("p_01", sankeyDraft.body as any, res, { valid: true });
    expect(diag).toEqual({
      proposal: "p_01",
      valid: true,
      rows: "13-50",
      distinct: { "key_accounts.name": "2-12", "products.name": "13-50" },
      nullShare: { value: 0 },
      otherBucket: "applied",
      truncated: false,
      renderErrors: [],
    });
    expect(DiagnosticsSchema.safeParse(diag).success).toBe(true);
    expect(repairReason(diag)).toBeNull();
    expect(DiagnosticsSchema.safeParse({ ...diag, distinct: { Alder: "1" } }).success).toBe(true);
    expect(DiagnosticsSchema.safeParse({ ...diag, rows: 58 }).success).toBe(false);
    expect(DiagnosticsSchema.safeParse({ ...diag, sample: ["Alder Foods"] }).success).toBe(false);
  });

  it("asks for repair on empty results", async () => {
    const res = await exec.run(sankeyDraft.body.data as any, { manifest: m, params: { month: "2030-01-01" }, today: DEMO_TODAY });
    expect(repairReason(renderDiagnostics("p", sankeyDraft.body as any, res, { valid: true }))).toMatch(/no rows/);
  });
});

describe("args and migration", () => {
  it("evaluates action args against a row", () => {
    const a = evalArgs(expiringDraft.body.encode.action.args as any, {
      row: { "products.id": "p_01", "products.name": "Ciocolata X" },
      inputs: { discount: 15 },
      today: DEMO_TODAY,
    });
    expect(a).toEqual({ name: "Clearance Ciocolata X", type: "discount", productIds: ["p_01"], keyAccountIds: [], dateFrom: "2026-11-02", dateTo: "2026-12-02", discountPct: 15 });
  });

  it("migrates renamed fields without a model (I13)", () => {
    const next = toManifest(
      defineBisque({
        ...contract,
        resources: {
          ...contract.resources,
          sales: {
            ...contract.resources.sales,
            fields: (({ value_ron, ...r }) => ({ ...r, value: z.number().meta({ renamedFrom: "value_ron" }) }))(contract.resources.sales.fields),
          },
        },
        // A metric names fields too: the contract's author renames it there as well, or the contract is refused.
        metrics: { ...contract.metrics, sales_value: { ...contract.metrics!.sales_value, field: "value" } as never },
      }),
    );
    const migrated = migrateDraft(sankeyDraft as unknown as Draft, contractDiff(m, next).renames)!;
    expect(migrated.body.data.measures).toEqual([{ sum: "value", as: "value" }]);
    expect(validateDraft(migrated, next, { role: "member" }).problems).toEqual([]);
    expect(validateDraft(sankeyDraft, next, { role: "member" }).ok).toBe(false);
  });
});
