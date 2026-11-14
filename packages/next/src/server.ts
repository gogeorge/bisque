import { ENV, PRODUCT, signToken, type Role } from "@bisque/core";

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
  // The conductor refuses tokens without these, so say which one is missing here, where the host can fix it.
  for (const k of ["tenant", "user", "role"] as const) if (typeof o[k] !== "string" || !o[k]) throw new Error(`mintBisqueToken: ${k} must be a non-empty string`);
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
 * CSP additions for `next.config.ts` headers. v1 needs only the conductor
 * for the composer; the sandbox frame origin is added with L3 code artifacts.
 */
export function bisqueCsp(opts: { conductorUrl?: string } = {}): Record<string, string[]> {
  return { "connect-src": [opts.conductorUrl ?? process.env[ENV.conductorUrl] ?? PRODUCT.conductorUrl] };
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
  for (const [k, v] of Object.entries(add)) map.set(k, [...new Set([...(map.get(k) ?? (k === "connect-src" ? ["'self'"] : [])), ...v])]);
  return [...map.entries()].map(([k, v]) => [k, ...v].join(" ")).join("; ");
}
