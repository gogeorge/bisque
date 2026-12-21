import { ENV, PRODUCT, signToken, type Role } from "@bisquejs/core";

export type MintOptions = {
  /** BISQUE_SECRET_KEY. Server-side only. */
  secret: string;
  /** The app id from the dashboard; defaults to BISQUE_APP. */
  app?: string;
  tenant: string;
  user: string;
  role: Role;
  locale?: string;
  /** Seconds; 15 minutes by default. */
  ttl?: number;
};

/**
 * The host's token route body (Listing 2): a short-lived session token for
 * the signed-in user, returned as `{ token, expiresAt }`. The composer calls
 * this route on the host's own origin, so the secret never reaches a browser.
 */
export async function mintBisqueToken(o: MintOptions): Promise<Response> {
  const app = o.app ?? process.env[`${PRODUCT.envPrefix}APP`];
  if (!o.secret) throw new Error(`${ENV.secretKey} is not set`);
  if (!app) throw new Error(`pass app, or set ${PRODUCT.envPrefix}APP`);
  const ttl = Math.min(Math.max(o.ttl ?? 900, 60), 3600);
  const now = Date.now();
  const token = await signToken({ app, tenant: o.tenant, sub: o.user, role: o.role, ...(o.locale ? { locale: o.locale } : {}) }, o.secret, ttl, now);
  return new Response(JSON.stringify({ token, expiresAt: now + ttl * 1000 }), {
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

/**
 * A whole token route from a session reader:
 * `export const POST = createTokenRoute(async (req) => session ? {...} : null)`.
 */
export function createTokenRoute(read: (req: Request) => Promise<Omit<MintOptions, "secret"> | null>, opts: { secret?: string } = {}) {
  return async (req: Request): Promise<Response> => {
    const s = await read(req);
    if (!s) return new Response(null, { status: 401 });
    return mintBisqueToken({ ...s, secret: opts.secret ?? process.env[ENV.secretKey] ?? "" });
  };
}

/**
 * CSP additions for `next.config.ts` headers: the conductor, for the
 * composer, and `'wasm-unsafe-eval'`, which lets the page compile Bisque
 * Turbo's WebAssembly interpreter (any user can turn Turbo on with `/turbo`).
 * It allows WebAssembly only, not `eval` or inline script, and the
 * interpreter is embedded in the bundle, so no new origin is needed. Pass
 * `turbo: false` for contracts that say `turbo: false`.
 */
export function bisqueCsp(opts: { conductorUrl?: string; turbo?: boolean } = {}): Record<string, string[]> {
  return {
    "connect-src": [opts.conductorUrl ?? process.env[ENV.conductorUrl] ?? PRODUCT.conductorUrl],
    ...(opts.turbo !== false ? { "script-src": ["'wasm-unsafe-eval'"] } : {}),
  };
}

/** Merges directives into an existing CSP header value. */
export function mergeCsp(header: string, add: Record<string, string[]>): string {
  const map = new Map<string, string[]>();
  for (const part of header
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)) {
    const [k, ...v] = part.split(/\s+/);
    map.set(k, v);
  }
  // A directive the header lacks falls back to default-src; start from it so adding one never narrows the policy.
  const seed = (k: string) => map.get(k) ?? map.get("default-src") ?? (k === "connect-src" ? ["'self'"] : []);
  // 'none' stands alone in a directive, so it goes once something is added.
  for (const [k, v] of Object.entries(add)) {
    // With neither script-src nor default-src, scripts and WebAssembly are unrestricted: adding script-src would narrow that.
    if (k === "script-src" && !map.has(k) && !map.has("default-src")) continue;
    map.set(k, [...new Set([...seed(k).filter((x) => x !== "'none'"), ...v])]);
  }
  return [...map.entries()].map(([k, v]) => [k, ...v].join(" ")).join("; ");
}
