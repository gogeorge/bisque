import type { Role } from "./types";

/**
 * Session tokens are HS256 JWTs minted by the host's token route with
 * BISQUE_SECRET_KEY and verified by the conductor. They carry who is asking
 * and in which role; the conductor uses the role to validate proposals the
 * same way the host will. WebCrypto only, so this runs in Node, edge
 * runtimes and browsers alike.
 */
export type TokenClaims = {
  app: string;
  tenant: string;
  sub: string;
  role: Role;
  locale?: string;
  iat: number;
  exp: number;
};

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string): Uint8Array {
  const pad = s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "";
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function hmac(secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

export async function signToken(claims: Omit<TokenClaims, "iat" | "exp">, secret: string, ttlSeconds = 900, now = Date.now()): Promise<string> {
  const iat = Math.floor(now / 1000);
  const body: TokenClaims = { ...claims, iat, exp: iat + ttlSeconds };
  const head = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = b64url(enc.encode(JSON.stringify(body)));
  const sig = b64url(await hmac(secret, `${head}.${payload}`));
  return `${head}.${payload}.${sig}`;
}

export type VerifyError = "malformed" | "signature" | "expired" | "claims";
export type VerifyResult = { ok: true; claims: TokenClaims } | { ok: false; error: VerifyError };

/** How far a token's `iat` may lie in the future, for clocks that drift between host and conductor. */
export const CLOCK_SKEW_SECONDS = 60;

/**
 * Verifies a token against one secret, or against several while a key is
 * being rotated (the current one first, then the ones still accepted). The
 * signature makes the claims authentic, not well formed, so their shape is
 * checked too: a host bug that mints a token without a tenant must fail here,
 * not as a limiter keyed on `undefined`.
 */
export async function verifyToken(token: string, secret: string | readonly string[], now = Date.now()): Promise<VerifyResult> {
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, error: "malformed" };
  const [head, payload, sig] = parts;
  const header = decodeJson(head);
  if (header?.alg !== "HS256") return { ok: false, error: "malformed" };
  const secrets = (typeof secret === "string" ? [secret] : secret).filter(Boolean);
  let signed = false;
  for (const s of secrets) {
    // Every key is tried, so the time taken does not say which one matched.
    if (constantTimeEqual(b64url(await hmac(s, `${head}.${payload}`)), sig)) signed = true;
  }
  if (!signed) return { ok: false, error: "signature" };
  const claims = decodeJson(payload);
  if (!claims) return { ok: false, error: "malformed" };
  if (typeof claims.exp !== "number" || claims.exp * 1000 < now) return { ok: false, error: "expired" };
  if (!validClaims(claims, now)) return { ok: false, error: "claims" };
  return { ok: true, claims };
}

const nonEmpty = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 256;

function validClaims(c: Record<string, unknown>, now: number): c is TokenClaims {
  if (!nonEmpty(c.app) || !nonEmpty(c.tenant) || !nonEmpty(c.sub) || !nonEmpty(c.role)) return false;
  if (c.locale !== undefined && !nonEmpty(c.locale)) return false;
  if (typeof c.iat !== "number" || !Number.isFinite(c.iat)) return false;
  if (c.iat > now / 1000 + CLOCK_SKEW_SECONDS) return false;
  return (c.exp as number) >= c.iat;
}

function decodeJson(part: string): Record<string, unknown> | undefined {
  try {
    const v = JSON.parse(new TextDecoder().decode(fromB64url(part)));
    return v && typeof v === "object" && !Array.isArray(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** String comparison whose time does not depend on where the inputs differ. */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
