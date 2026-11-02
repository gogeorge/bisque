import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ContractManifest } from "@bisque/contract";

export type AppConfig = {
  app: string;
  /** BISQUE_SECRET_KEY: signs session tokens and authorizes `bisque push`. */
  secretKey: string;
  /** Origins allowed to call the conductor from a browser (the host app). */
  allowedOrigins: string[];
};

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
