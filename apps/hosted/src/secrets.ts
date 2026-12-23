import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

export const randomToken = () => randomBytes(32).toString("base64url");
export const randomId = (prefix: string) => `${prefix}_${randomBytes(9).toString("hex")}`;
/** For random tokens only: they need no salt or slow hash, unlike passwords. */
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

const COST = { N: 2 ** 15, r: 8, p: 3 };
const derive = (password: string, salt: Buffer, o = COST) =>
  new Promise<Buffer>((ok, bad) => scrypt(password.normalize("NFKC"), salt, 32, { ...o, maxmem: 256 * o.N * o.r }, (e, k) => (e ? bad(e) : ok(k))));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return ["scrypt", COST.N, COST.r, COST.p, salt.toString("base64"), (await derive(password, salt)).toString("base64")].join("$");
}

let decoy: Promise<string> | null = null;

/** Takes as long for an account that does not exist, so timing does not say which emails are known. */
export async function checkPassword(password: string, stored: string | undefined): Promise<boolean> {
  decoy ??= hashPassword(randomToken());
  const [, N, r, p, salt, hash] = (stored ?? (await decoy)).split("$");
  const key = await derive(password, Buffer.from(salt, "base64"), { N: Number(N), r: Number(r), p: Number(p) });
  return timingSafeEqual(key, Buffer.from(hash, "base64")) && !!stored;
}

export type Vault = { seal(value: string, about: string): string; open(sealed: string, about: string): string };

/**
 * Encrypts app secret keys at rest. Verifying a session token needs the key
 * itself, so a hash will not do. `about` (the app id) is bound to the value:
 * a sealed key copied to another app's row does not open.
 */
export function vault(masterKey: string): Vault {
  const key = Buffer.from(masterKey, "base64");
  if (key.length !== 32) throw new Error("BISQUE_MASTER_KEY must be 32 random bytes in base64: openssl rand -base64 32");
  return {
    seal(value, about) {
      const iv = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(about));
      const body = Buffer.concat([c.update(value, "utf8"), c.final()]);
      return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), body.toString("base64")].join(".");
    },
    open(sealed, about) {
      const [v, iv, tag, body] = sealed.split(".");
      if (v !== "v1") throw new Error("unknown secret format");
      const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"), { authTagLength: 16 }).setAAD(Buffer.from(about)).setAuthTag(Buffer.from(tag, "base64"));
      return Buffer.concat([d.update(Buffer.from(body, "base64")), d.final()]).toString("utf8");
    },
  };
}
