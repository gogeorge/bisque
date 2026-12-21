import { describe, expect, it } from "vitest";
import { verifyToken } from "@bisquejs/core";
import { bisqueCsp, createTokenRoute, mergeCsp, mintBisqueToken } from "../src/server";
import { defineBisque, z } from "../src";

describe("@bisquejs/next", () => {
  it("mints a short-lived token the conductor can verify", async () => {
    const res = await mintBisqueToken({ secret: "sk_test", app: "4caster", tenant: "stv", user: "u1", role: "member", ttl: 900 });
    expect(res.headers.get("cache-control")).toBe("no-store");
    const { token, expiresAt } = await res.json();
    const v = await verifyToken(token, "sk_test");
    expect(v.ok && v.claims).toMatchObject({ app: "4caster", tenant: "stv", sub: "u1", role: "member" });
    expect(expiresAt - Date.now()).toBeLessThanOrEqual(900_000);
    expect((await verifyToken(token, "other")).ok).toBe(false);
  });

  it("refuses anonymous callers", async () => {
    const route = createTokenRoute(async () => null, { secret: "sk_test" });
    expect((await route(new Request("http://x/api/bisque/token", { method: "POST" }))).status).toBe(401);
  });

  it("adds the conductor to an existing CSP", () => {
    expect(mergeCsp("default-src 'self'; connect-src 'self' https://x.supabase.co", { "connect-src": ["https://api.bisque.example"] })).toBe(
      "default-src 'self'; connect-src 'self' https://x.supabase.co https://api.bisque.example",
    );
  });

  it("adds what Bisque Turbo needs without narrowing the policy", () => {
    expect(mergeCsp("default-src 'self' https://cdn.example; img-src *", bisqueCsp({ conductorUrl: "https://c.example", turbo: true }))).toBe(
      "default-src 'self' https://cdn.example; img-src *; connect-src 'self' https://cdn.example https://c.example; script-src 'self' https://cdn.example 'wasm-unsafe-eval'",
    );
    expect(mergeCsp("script-src 'none'", bisqueCsp({ conductorUrl: "https://c.example", turbo: true }))).toBe(
      "script-src 'wasm-unsafe-eval'; connect-src 'self' https://c.example",
    );
    // On by default: any user can turn Turbo on with /turbo. Off only for contracts that say turbo: false.
    expect(bisqueCsp({ conductorUrl: "https://c.example" })["script-src"]).toEqual(["'wasm-unsafe-eval'"]);
    expect(bisqueCsp({ conductorUrl: "https://c.example", turbo: false })["script-src"]).toBeUndefined();
    // A header that leaves scripts open stays open: no script-src is added.
    expect(mergeCsp("img-src *", bisqueCsp({ conductorUrl: "https://c.example" }))).toBe("img-src *; connect-src 'self' https://c.example");
  });

  it("re-exports the contract API for bisque.config.ts", () => {
    expect(defineBisque({ app: "a", version: "0.1.0", resources: { t: { fields: { id: z.string() } } }, slots: { s: { accepts: ["spec"] } } }).app).toBe("a");
  });
});
