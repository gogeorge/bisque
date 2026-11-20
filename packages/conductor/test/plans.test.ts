import { describe, expect, it } from "vitest";
import type { TokenClaims } from "@bisque/core";
import { kvLimiter, memoryKv, memoryLimiter, type LimitOptions } from "../src";
import { tenantLimitsFromEnv } from "../src/env";

const claims = (tenant: string, sub = "u1"): TokenClaims => ({ app: "a", tenant, sub, role: "member", iat: 0, exp: 0 }) as TokenClaims;
// A large customer on an enterprise plan; everyone else on the defaults, except a trial.
const plans: Record<string, LimitOptions> = { bigco: { tenantPerMinute: 1000, userPerMinute: 1000, tenantTokensPerDay: 50_000_000 }, trial: { tenantTokensPerDay: 1_000 } };
const byPlan = (c: TokenClaims) => plans[c.tenant] ?? {};

describe("limits per tenant", () => {
  for (const [name, make] of [
    ["memoryLimiter", () => memoryLimiter(byPlan)],
    [
      "kvLimiter",
      () =>
        kvLimiter(
          memoryKv(() => 0),
          byPlan,
        ),
    ],
  ] as const)
    it(`${name} applies each tenant's own plan`, async () => {
      const l = make();
      let big = 0;
      let small = 0;
      for (let i = 0; i < 200; i++) {
        if ((await l.check(claims("bigco", `u${i % 5}`), 0)).ok) big++;
        if ((await l.check(claims("smallco", `u${i % 50}`), 0)).ok) small++;
      }
      expect(big).toBe(200);
      expect(small).toBe(120);
      await l.spend(claims("trial"), 1_500, 0);
      expect(await l.check(claims("trial"), 0)).toMatchObject({ ok: false, reason: "tenant_budget" });
      await l.spend(claims("bigco"), 1_500, 0);
      expect((await l.check(claims("bigco", "u9"), 0)).ok).toBe(true);
    });
});

describe("BISQUE_TENANT_LIMITS", () => {
  it("reads plans by tenant, and refuses a typo instead of applying defaults", () => {
    expect(tenantLimitsFromEnv('{"bigco":{"tenantPerMinute":1000}}')).toEqual({ bigco: { tenantPerMinute: 1000 } });
    expect(() => tenantLimitsFromEnv('{"bigco":{"tenantsPerMinute":1000}}')).toThrow(/tenantsPerMinute/);
    expect(() => tenantLimitsFromEnv('{"bigco":{"tenantPerMinute":-1}}')).toThrow(/positive whole number/);
    expect(() => tenantLimitsFromEnv("not json")).toThrow(/must be JSON/);
    expect(tenantLimitsFromEnv(undefined)).toBeUndefined();
  });
});
