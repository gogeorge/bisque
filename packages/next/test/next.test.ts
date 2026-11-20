import { describe, expect, it } from "vitest";
import { verifyToken } from "@bisque/core";
import { createTokenRoute, mergeCsp, mintBisqueToken } from "../src/server";
import { defineBisque, z } from "../src";

describe("@bisque/next", () => {
  it("mints a short-lived token the conductor can verify", async () => {
    const res = await mintBisqueToken({ secret: "sk_test", app: "4caster", tenant: "stv", user: "u1", role: "member", ttl: 900 });
    expect(res.headers.get("cache-control")).toBe("no-store");
    const { token, expiresAt } = await res.json();
    const v = await verifyToken(token, "sk_test");
    expect(v.ok && v.claims).toMatchObject({ app: "4caster", tenant: "stv", sub: "u1", role: "member" });
    expect(expiresAt - Date.now()).toBeLessThanOrEqual(900_000);
    expect((await verifyToken(token, "other")).ok).toBe(false);
  });

  it("refuses to mint a token the conductor would refuse", async () => {
    await expect(mintBisqueToken({ secret: "sk_test", app: "a", tenant: "", user: "u1", role: "member" })).rejects.toThrow(/tenant must be/);
    await expect(mintBisqueToken({ secret: "sk_test", app: "a", tenant: "t", user: undefined as never, role: "member" })).rejects.toThrow(/user must be/);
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

  it("re-exports the contract API for bisque.config.ts", () => {
    expect(defineBisque({ app: "a", version: "0.1.0", resources: { t: { fields: { id: z.string() } } }, slots: { s: { accepts: ["spec"] } } }).app).toBe("a");
  });
});
