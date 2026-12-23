import { describe, expect, it } from "vitest";
import { signToken } from "@bisquejs/core";
import { contractHash } from "@bisquejs/contract";
import { appBody, live, manifest, setup } from "./setup";

describe("apps and the shared conductor", () => {
  it("serves a signed contract with the app's own key, until the key is rotated", async () => {
    const x = await setup();
    const ana = await x.person("Ana");
    const ask = await live(x, ana);
    expect(await ask()).toMatchObject({ status: 200, cors: "https://ledgerly.example", body: { type: "ask" } });
    // The plan includes only Haiku, though the app's default is another model.
    expect(x.models).toEqual(["claude-haiku-5-5"]);
    const stored = JSON.stringify(await x.db.query("select secret_key from apps"));
    expect(stored).not.toContain("sk_live");
    const state = (await ana("/state")).state;
    expect(state.apps[0].contract?.review?.signer).toBe("Ana <ana@example.com>");
    expect(state.apps[0].pushes).toMatchObject([{ version: "1.0.0", by: "Ana" }]);
    expect(state.hosted.usage.ledgerly).toEqual({ requests: 1, tokens: 60_000, costUsd: 0.01, unpriced: 0 });
    await ana("/apps/ledgerly/rotate", {});
    expect((await ask()).status).toBe(401);
  });

  it("does not serve an unsigned contract once the app requires signatures", async () => {
    const x = await setup();
    const ana = await x.person("Ana");
    await ana("/apps/new", appBody);
    const { settings } = (await ana("/state")).state.apps[0];
    await ana("/apps/ledgerly/settings", { settings: { ...settings, requireSignature: false }, what: "Changed limits" });
    expect((await ana("/apps/ledgerly/push", { manifest })).errors).toBeUndefined();
    const hash = await contractHash(manifest);
    const key = (await ana("/apps/ledgerly/secret", {})).value as string;
    const ask = async () => {
      const t = await signToken({ app: "ledgerly", tenant: "t", sub: "u", role: "member" }, key, 900, x.clock.now);
      return (
        await x.service.app.request("/v1/propose", {
          method: "POST",
          headers: { authorization: `Bearer ${t}`, "content-type": "application/json" },
          body: JSON.stringify({ prompt: "hi", context: { locale: "en", values: {} }, contract: { app: "ledgerly", version: "1.0.0", hash } }),
        })
      ).status;
    };
    expect(await ask()).toBe(200);
    // Production turns signatures on, whatever the settings request says.
    await ana("/apps/ledgerly/general", { ...appBody, environment: "production" });
    await ana("/apps/ledgerly/settings", { settings: { ...settings, requireSignature: false }, what: "x" });
    expect(await ask()).toBe(409);
  });

  it("accepts bisque push with the secret key, and lists it", async () => {
    const x = await setup();
    const ana = await x.person("Ana");
    await ana("/apps/new", appBody);
    const key = (await ana("/apps/ledgerly/secret", {})).value;
    const push = (k: unknown) =>
      x.service.app.request("/v1/apps/ledgerly/contracts", {
        method: "POST",
        headers: { authorization: `Bearer ${k}`, "content-type": "application/json" },
        body: JSON.stringify({ manifest, review: { contractHash: manifestHash, signer: "dev@ledgerly", signedAt: "2026-12-01" } }),
      });
    const manifestHash = await contractHash(manifest);
    expect((await push("sk_live_wrong")).status).toBe(401);
    expect((await push(key)).status).toBe(200);
    expect((await ana("/state")).state.apps[0].pushes[0].by).toBe("dev@ledgerly (bisque push)");
  });

  it("stops at the plan's requests, and at the app's own rate limit", async () => {
    const x = await setup();
    const ana = await x.person("Ana");
    const ask = await live(x, ana);
    await ask();
    await ask();
    expect((await ask()).body).toMatchObject({ type: "error", message: expect.stringMatching(/used its assistant for this month/) });
    x.clock.now = Date.UTC(2027, 0, 1, 0, 1);
    const jan = (await ana("/state")).state.hosted.billing.usage;
    expect(jan.requests).toBe(0);
    const { settings } = (await ana("/state")).state.apps[0];
    await ana("/apps/ledgerly/settings", { settings: { ...settings, limits: { ...settings.limits, userPerMinute: 1 } }, what: "Changed limits" });
    expect((await ask()).status).toBe(200);
    expect((await ask()).status).toBe(429);
  });

  it("refuses the model to a team whose owner has not confirmed an address", async () => {
    const x = await setup();
    const ask = await live(x, await x.person("Ana", false));
    expect((await ask()).body).toMatchObject({ type: "error", message: expect.stringMatching(/not switched on/) });
    expect(x.models).toEqual([]);
  });

  it("refuses settings the service cannot honour", async () => {
    const x = await setup();
    const ana = await x.person("Ana");
    await ana("/apps/new", appBody);
    const { settings } = (await ana("/state")).state.apps[0];
    const save = (over: object) => ana("/apps/ledgerly/settings", { settings: { ...settings, ...over }, what: "x" });
    expect((await save({ providers: ["openai"] })).status).toBe(400);
    expect((await save({ models: { ...settings.models, anthropic: "claude-imaginary-9" } })).status).toBe(400);
    expect((await save({ models: { ...settings.models, anthropic: "claude-opus-5-6" } })).errors.form).toMatch(/plan doesn't include/);
    expect((await save({ limits: { ...settings.limits, tokensPerDay: -1 } })).status).toBe(400);
  });
});
