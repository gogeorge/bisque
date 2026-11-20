import { describe, expect, it } from "vitest";
import { toManifest, validateManifest } from "../src";
import { contract } from "../../../examples/4caster-fixture/src";

const m = toManifest(contract);
const codes = (x: unknown) => validateManifest(x).map((p) => `${p.path} ${p.code}`);

describe("validateManifest", () => {
  it("accepts what toManifest builds, after a JSON round trip, with keys it does not know", () => {
    expect(validateManifest(m)).toEqual([]);
    expect(validateManifest({ ...JSON.parse(JSON.stringify(m)), addedLater: { x: 1 } })).toEqual([]);
  });

  it("refuses shapes the validators would trip on", () => {
    expect(validateManifest({}).length).toBeGreaterThan(0);
    expect(validateManifest(null).length).toBeGreaterThan(0);
    expect(codes({ ...m, resources: { sales: { fields: {} } } })[0]).toMatch(/^resources\.sales\.\w+ schema$/);
    expect(codes({ ...m, intents: { x: { ...Object.values(m.intents)[0], batch: 0 } } })).toEqual(["intents.x.batch schema"]);
    expect(codes({ ...m, theme: { accent: "colour" } })).toEqual(["theme.accent schema"]);
  });

  it("refuses references to things the manifest lacks", () => {
    const sales = m.resources.sales;
    expect(codes({ ...m, resources: { ...m.resources, sales: { ...sales, fields: { ...sales.fields, product_id: { ...sales.fields.product_id, ref: "nowhere" } } } } })).toEqual([
      "resources.sales.fields.product_id.ref unknown_resource",
    ]);
    expect(codes({ ...m, resources: { ...m.resources, sales: { ...sales, share: ["secret"] } } })).toEqual(["resources.sales.share unknown_field"]);
    const [slotName, slot] = Object.entries(m.slots)[0];
    expect(codes({ ...m, slots: { ...m.slots, [slotName]: { ...slot, context: ["nope"] } } })).toEqual([`slots.${slotName}.context context`]);
    expect(codes({ ...m, defaultLocale: "fr" })).toEqual(["defaultLocale locale"]);
    const [iName, intent] = Object.entries(m.intents).find(([, i]) => i.policy === "confirm")!;
    expect(codes({ ...m, intents: { ...m.intents, [iName]: { ...intent, automate: true } } })).toEqual([`intents.${iName}.automate schema`]);
  });
});
