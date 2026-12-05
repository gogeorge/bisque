import { contractHash, toManifest } from "@crasi/bisque-contract";
import { createConductorApp, memoryRegistry, ScriptedProvider, toolUse, type ModelBlock } from "@crasi/bisque-conductor";
import { signToken } from "@crasi/bisque-core";
import { contract, demoBrain } from "@crasi/bisque-fixture-4caster";
import { readUser, USERS } from "./host";

/**
 * The hosted demo's stand-in for both servers, inside this page: the
 * conductor with the scripted model, and the host's token route. Built only
 * with `vite build --mode hosted`, so the demo can be a static link. The
 * local demo (`pnpm demo`) keeps them as real HTTP services, with the custody
 * boundary between processes. Requests still go through `fetch`'s shape and
 * the inspector, so what it shows is what would cross the wire.
 */
const bytes = crypto.getRandomValues(new Uint8Array(12));
// A fresh key per page load: it only ever signs tokens for this page's own conductor.
const secret = `sk_page_${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;

const app = createConductorApp({
  registry: memoryRegistry([{ app: contract.app, secretKey: secret, allowedOrigins: [location.origin] }]),
  model: new ScriptedProvider((req): ModelBlock[] => {
    const turn = demoBrain(req.messages as never);
    return "text" in turn ? [{ type: "text", text: turn.text }] : [toolUse(turn.tool, turn.input)];
  }),
  // Nothing here costs anything, and a visitor clicking fast shouldn't meet a 429.
  limiter: false,
});

/** `bisque push`, as the local demo does it at startup: names and schemas only. */
const ready = (async () => {
  const manifest = toManifest(contract);
  const r = await app.request(`/v1/apps/${contract.app}/contracts`, {
    method: "POST",
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
    body: JSON.stringify({ manifest, review: { contractHash: await contractHash(manifest), signer: "demo (fixture contract)", signedAt: new Date().toISOString() } }),
  });
  if (!r.ok) throw new Error(`push failed: ${r.status} ${await r.text()}`);
})();

export const inPageFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input), location.href);
  if (url.pathname.endsWith("/api/bisque/token")) {
    const user = readUser();
    const u = USERS[user];
    const ttl = 900;
    const token = await signToken({ app: contract.app, tenant: u.tenant, sub: user, role: u.role, locale: u.locale }, secret, ttl);
    return new Response(JSON.stringify({ token, expiresAt: Date.now() + ttl * 1000 }), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  }
  await ready;
  const headers = new Headers(init?.headers);
  headers.set("origin", location.origin);
  // The client calls `${__CONDUCTOR_URL__}/v1/…`; the conductor's own routes start at /v1.
  const base = new URL(__CONDUCTOR_URL__, location.href).pathname.replace(/\/$/, "");
  const path = url.pathname.startsWith(base) ? url.pathname.slice(base.length) : url.pathname;
  return app.request(`${path}${url.search}`, { ...init, headers });
};
