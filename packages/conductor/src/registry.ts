import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { formatProblems } from "@bisque/core";
import { contractHash, validateManifest, type ContractManifest } from "@bisque/contract";
import { ConductorError } from "./conductor";

export type AppConfig = {
  app: string;
  /** BISQUE_SECRET_KEY: signs session tokens and authorizes `bisque push`. */
  secretKey: string;
  /**
   * Keys being rotated out. Tokens signed with them, and pushes that present
   * them, are still accepted. Rotate by moving the old key here, deploying the
   * new one to the host, then removing the old one once its tokens expire.
   */
  previousSecretKeys?: string[];
  /**
   * When set, `bisque push` must present this key and the secret key no
   * longer authorizes it. The host's server holds the secret key; only CI
   * needs this one, so a leak on either side has a smaller reach.
   */
  pushKey?: string;
  /** Origins allowed to call the conductor from a browser (the host app). */
  allowedOrigins: string[];
};

/** Every key that verifies a session token for this app, the current one first. */
export function tokenKeys(a: AppConfig): string[] {
  return [a.secretKey, ...(a.previousSecretKeys ?? [])].filter(Boolean);
}

/** Every key that authorizes `bisque push` for this app. */
export function pushKeys(a: AppConfig): string[] {
  return a.pushKey ? [a.pushKey] : tokenKeys(a);
}

export type ReviewRecord = { contractHash: string; signer: string; signedAt: string; [k: string]: unknown };
export type StoredContract = { manifest: ContractManifest; hash: string; review: ReviewRecord; pushedAt: string };

/** Pushed contracts, keyed by app and hash. Contracts only: no data, no artifacts. */
export interface ContractRegistry {
  app(app: string): AppConfig | undefined;
  apps(): AppConfig[];
  get(app: string, hash: string): Promise<StoredContract | undefined>;
  put(c: StoredContract): Promise<void>;
}

export function memoryRegistry(apps: AppConfig[]): ContractRegistry {
  const contracts = new Map<string, StoredContract>();
  const byApp = new Map(apps.map((a) => [a.app, a]));
  return {
    app: (a) => byApp.get(a),
    apps: () => [...byApp.values()],
    get: async (app, hash) => contracts.get(`${app}/${hash}`),
    put: async (c) => void contracts.set(`${c.manifest.app}/${c.hash}`, c),
  };
}

/** File-backed registry for a single-node deployment: `<dir>/<app>/<hash>.json`. */
export function fileRegistry(apps: AppConfig[], dir: string): ContractRegistry {
  const mem = memoryRegistry(apps);
  return {
    app: mem.app,
    apps: mem.apps,
    async get(app, hash) {
      const hit = await mem.get(app, hash);
      if (hit) return hit;
      if (!/^[0-9a-f]{64}$/.test(hash) || !/^[\w.-]+$/.test(app)) return undefined;
      try {
        const c = JSON.parse(await readFile(join(dir, app, `${hash}.json`), "utf8")) as StoredContract;
        await mem.put(c);
        return c;
      } catch {
        return undefined;
      }
    },
    async put(c) {
      await mem.put(c);
      await mkdir(join(dir, c.manifest.app), { recursive: true });
      await writeFile(join(dir, c.manifest.app, `${c.hash}.json`), JSON.stringify(c, null, 2));
    },
  };
}

export type StaticContract = { manifest: ContractManifest; review: ReviewRecord | null };

/**
 * For a conductor running inside the host (a route handler): the contracts
 * come from the host's own bundle instead of `bisque push`, but the rule is
 * the same. A contract is served only when its review sheet is signed for
 * exactly its hash, unless `requireSignature` is off (development only).
 */
export function staticRegistry(
  apps: AppConfig[],
  contracts: StaticContract[],
  opts: { requireSignature?: boolean; onUnsigned?: (app: string, hash: string) => void } = {},
): ContractRegistry {
  const mem = memoryRegistry(apps);
  const requireSignature = opts.requireSignature ?? true;
  /** Bundled contracts refused for want of a signature, so the error can say so instead of "not pushed". */
  const unsigned = new Map<string, ReviewRecord | null>();
  let ready: Promise<void> | null = null;
  const load = () =>
    (ready ??= (async () => {
      for (const c of contracts) {
        const shape = validateManifest(c.manifest);
        if (shape.length) throw new Error(`the bundled ${c.manifest?.app ?? "?"} contract is malformed:\n${formatProblems(shape)}`);
        const hash = await contractHash(c.manifest);
        const signed = c.review?.contractHash === hash;
        if (!signed) opts.onUnsigned?.(c.manifest.app, hash);
        if (!signed && requireSignature) unsigned.set(`${c.manifest.app}/${hash}`, c.review);
        if (signed || !requireSignature)
          await mem.put({
            manifest: c.manifest,
            hash,
            review: c.review ?? { contractHash: hash, signer: "(unsigned, development)", signedAt: "" },
            pushedAt: new Date(0).toISOString(),
          });
      }
    })());
  return {
    app: mem.app,
    apps: mem.apps,
    async get(app, hash) {
      await load();
      const hit = await mem.get(app, hash);
      if (hit) return hit;
      if (unsigned.has(`${app}/${hash}`)) {
        const review = unsigned.get(`${app}/${hash}`);
        throw new ConductorError(
          409,
          review
            ? `the review sheet was signed for a different version of the ${app} contract (${review.contractHash.slice(0, 12)}…, not ${hash.slice(0, 12)}…); run bisque review --sign again and redeploy`
            : `the ${app} contract has no signed review sheet; run bisque review --sign and redeploy with bisque.review.json`,
        );
      }
      // The browser sent a contract this server is not running: an old tab after a deploy, usually.
      if (mem.app(app)) throw new ConductorError(409, "this page was built with a different version of the app; reload it");
      return undefined;
    },
    async put() {
      throw new Error("this registry serves the host's bundled contract; it does not accept pushes");
    },
  };
}
