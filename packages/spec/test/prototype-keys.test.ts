import { describe, expect, it } from "vitest";
import { own } from "@bisque/core";
import { canAct, canRead, toManifest } from "@bisque/contract";
import { compileSql, scopedTable, validateIR } from "@bisque/ir";
import { contract, sankeyDraft } from "../../../examples/4caster-fixture/src";
import { validateAutomation, validateDraft, validateThemeTokens } from "../src";

/**
 * Names reach the validators from requests, drafts, tokens and the model. On
 * plain objects, these find Object.prototype instead of nothing; every one
 * must be refused as unknown, never crash and never pass.
 */
const PROTO = ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"];
const m = toManifest(contract);
const role = { role: "member" };

describe("names that exist on Object.prototype", () => {
  it("own() sees only own entries", () => {
    for (const k of PROTO) expect(own({ a: 1 }, k)).toBeUndefined();
    expect(own({ a: 1 }, "a")).toBe(1);
    expect(own(undefined, "a")).toBeUndefined();
  });

  it.each(PROTO)("validateIR refuses %s as a resource, a field, a join target, an order column and a param", (k) => {
    const refused = (ir: unknown) => {
      const v = validateIR(ir, m, role);
      expect(v.ok).toBe(false);
      expect(v.problems.length).toBeGreaterThan(0);
    };
    refused({ scan: k, select: ["id"], limit: 1 });
    refused({ scan: "sales", select: [k], limit: 1 });
    refused({ scan: "sales", select: [`${k}.name`], limit: 1 });
    refused({ scan: "sales", join: [{ on: "product_id", to: k }], select: ["id"], limit: 1 });
    refused({ scan: "sales", select: ["id"], orderBy: [[k, "asc"]], limit: 1 });
    // Without declared params a {param} is resolved at run time; with them, it must be declared.
    expect(validateIR({ scan: "sales", where: [["month", "=", { param: k }]], select: ["id"], limit: 1 }, m, { ...role, params: { month: "string" } }).ok).toBe(false);
  });

  it.each(PROTO)("compileSql refuses %s as a field", (k) => {
    expect(() => compileSql({ scan: "sales", select: [k], limit: 1 }, { manifest: m, from: (r) => scopedTable(r, { t: 1 }) })).toThrow(/declared|unknown/);
    expect(() =>
      compileSql({ scan: "sales", select: ["id"], where: [["month", "=", { param: k }]], limit: 1 }, { manifest: m, from: (r) => scopedTable(r, { t: 1 }), params: {} }),
    ).toThrow(/no value/);
  });

  it.each(PROTO)("validateDraft refuses %s as a slot, an intent and a context binding", (k) => {
    const draft = structuredClone(sankeyDraft) as unknown as Record<string, any>;
    expect(validateDraft({ ...draft, placement: { ...draft.placement, slot: k } }, m, role).ok).toBe(false);
    expect(validateDraft({ ...draft, manifest: { ...draft.manifest, acts: [k] } }, m, role).ok).toBe(false);
    expect(validateDraft({ ...draft, body: { ...draft.body, params: { month: { bind: `host.context.${k}` } } } }, m, role).ok).toBe(false);
  });

  it.each(PROTO)("validateAutomation refuses %s as a channel or an intent", (k) => {
    const base = {
      kind: "automation",
      title: { en: "x" },
      schedule: { every: "day" },
      data: { scan: "sales", select: ["id"], limit: 1 },
      when: "rows",
      repeat: "all",
      columns: [{ field: "id" }],
    };
    const am = toManifest({ ...contract, automations: { cadence: "day", channels: { email: { label: "email" } } } } as typeof contract);
    expect(validateAutomation({ ...base, then: { notify: k }, manifest: { reads: ["sales"], acts: [], channels: [k] } }, am, role).ok).toBe(false);
    expect(validateAutomation({ ...base, then: { intent: k, args: {} }, manifest: { reads: ["sales"], acts: [k], channels: [] } }, am, role).ok).toBe(false);
  });

  it.each(PROTO)("roles, intents and theme tokens named %s are unknown", (k) => {
    expect(canAct(m, "member", k)).toBe(false);
    expect(canRead(m, "member", k)).toBe(false);
    const roled = { ...m, roles: { member: { reads: "*" as const } } };
    expect(canRead(roled, k, "sales")).toBe(false);
    expect(validateThemeTokens({ [k]: "#fff" }, { ...m, theme: { accent: "color" } }, { role: "admin" }).ok).toBe(false);
  });
});
