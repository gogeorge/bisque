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

export type VerifyResult = { ok: true; claims: TokenClaims } | { ok: false; error: "malformed" | "signature" | "expired" };

export async function verifyToken(token: string, secret: string, now = Date.now()): Promise<VerifyResult> {
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, error: "malformed" };
  const [head, payload, sig] = parts;
  const expected = b64url(await hmac(secret, `${head}.${payload}`));
  if (!constantTimeEqual(expected, sig)) return { ok: false, error: "signature" };
  let claims: TokenClaims;
  try {
    claims = JSON.parse(new TextDecoder().decode(fromB64url(payload)));
  } catch {
    return { ok: false, error: "malformed" };
  }
  if (typeof claims.exp !== "number" || claims.exp * 1000 < now) return { ok: false, error: "expired" };
  return { ok: true, claims };
}

/** String comparison whose time does not depend on where the inputs differ. */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
