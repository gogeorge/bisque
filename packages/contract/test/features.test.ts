import { describe, expect, it } from "vitest";
import { contract } from "../../../examples/4caster-fixture/src";
import {
  contractHash,
  defineBisque,
  FEATURE_IDS,
  FEATURE_TIERS,
  featureOn,
  featureProblems,
  featuresBehindTurbo,
  featuresOn,
  resolveFeatures,
  toManifest,
  turboMatters,
  z,
  type FeatureTiers,
} from "../src";

const m = toManifest(contract);
const allMain = Object.fromEntries(FEATURE_IDS.map((f) => [f, "main"])) as FeatureTiers;

describe("feature tiers", () => {
  it("default to Bisque's table, which today keeps everything behind /turbo", () => {
    expect(resolveFeatures(m)).toEqual(FEATURE_TIERS);
    expect(turboMatters(resolveFeatures(m))).toBe(true);
    expect(featuresOn(resolveFeatures(m), false)).toEqual([]);
    expect(featuresOn(resolveFeatures(m), true)).toEqual(FEATURE_IDS);
  });

  it("move features to main with a new base table, and retire Turbo once all are main", () => {
    const t = resolveFeatures(m, allMain);
    expect(turboMatters(t)).toBe(false);
    expect(featuresOn(t, false)).toEqual(FEATURE_IDS);
    const some = resolveFeatures(m, { ...FEATURE_TIERS, code: "main", memory: "main" });
    expect(featuresOn(some, false)).toEqual(["code", "memory"]);
    expect(featuresBehindTurbo(some)).not.toContain("memory");
  });

  it("take a per-app override, and never make a feature more available than what it depends on", () => {
    const t = resolveFeatures(toManifest(defineBisque({ ...contract, features: { hooks: "main", addons: "turbo", dialogs: "off" } })));
    // hooks depends on addons (turbo), which depends on code (turbo): hooks is capped at turbo.
    expect(t.hooks).toBe("turbo");
    expect(t.dialogs).toBe("off");
    const noCode = resolveFeatures(toManifest(defineBisque({ ...contract, features: { code: "off" } })));
    expect(noCode.memory).toBe("off");
    expect(noCode.hooks).toBe("off");
    // Scripts in automations do not depend on code views.
    expect(noCode.automationScripts).toBe("turbo");
    expect(featureOn(t, "hooks", false)).toBe(false);
    expect(featureOn(t, "hooks", true)).toBe(true);
  });

  it("are all off with turbo: false, and code is off where there is nowhere to put it", () => {
    expect(Object.values(resolveFeatures(toManifest(defineBisque({ ...contract, turbo: false }))))).toEqual(FEATURE_IDS.map(() => "off"));
    const bare = toManifest(defineBisque({ app: "x", resources: { a: { fields: { id: z.string() } } }, slots: { s: { accepts: ["theme" as never] } } }));
    expect(resolveFeatures(bare, allMain).code).toBe("off");
  });

  it("check the contract's features and keep the hash of contracts that do not set them", async () => {
    expect(featureProblems({ memory: "on", nope: "main" })).toEqual(["features.memory: tier must be main, turbo or off", expect.stringContaining('unknown feature "nope"')]);
    expect(() => defineBisque({ ...contract, features: { memory: "maybe" as never } })).toThrow(/tier must be main, turbo or off/);
    expect(m.features).toBeUndefined();
    expect(JSON.stringify(m)).not.toContain("features");
    const withFeatures = toManifest(defineBisque({ ...contract, features: { memory: "main" } }));
    expect(withFeatures.features).toEqual({ memory: "main" });
    expect(await contractHash(withFeatures)).not.toBe(await contractHash(m));
  });
});
