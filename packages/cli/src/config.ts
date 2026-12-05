import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createJiti } from "jiti";
import { PRODUCT, pkg } from "@crasi/bisque-core";
import * as ownContract from "@crasi/bisque-contract";
import type { Contract, ContractManifest } from "@crasi/bisque-contract";
import type { BisqueFixtures, Introspected, ReviewRecord } from "./review";

export type Loaded = {
  root: string;
  configPath: string;
  contract: Contract;
  manifest: ContractManifest;
  hash: string;
  fixtures?: BisqueFixtures;
};

const CANDIDATES = [PRODUCT.configFile, `src/${PRODUCT.configFile}`];

export function findConfig(root: string, explicit?: string): string {
  if (explicit) {
    const p = resolve(root, explicit);
    if (!existsSync(p)) throw new Error(`no config at ${p}`);
    return p;
  }
  for (const c of CANDIDATES) if (existsSync(join(root, c))) return join(root, c);
  throw new Error(`no ${PRODUCT.configFile} found in ${root} or ${root}/src. Run \`${PRODUCT.cli} init\` first.`);
}

/**
 * Loads the host's contract with the host's own copy of the contract package
 * when it has one, so Zod metadata registered by the host's Zod is read by
 * the same Zod (two copies would each keep their own registry).
 */
export async function loadConfig(root: string, explicit?: string): Promise<Loaded> {
  const configPath = findConfig(root, explicit);
  const jiti = createJiti(pathToFileURL(configPath).href, { interopDefault: true, moduleCache: false });
  const mod = (await jiti.import(configPath)) as { default?: Contract; contract?: Contract; bisque?: Contract; fixtures?: BisqueFixtures };
  const contract = mod.default ?? mod.contract ?? mod.bisque;
  if (!contract || typeof contract !== "object" || !("resources" in contract)) throw new Error(`${configPath} must export the contract (export default defineBisque({...}))`);
  let lib: typeof ownContract = ownContract;
  try {
    lib = (await jiti.import(pkg("contract"))) as typeof ownContract;
  } catch {
    // The host has no copy of its own: use ours.
  }
  const manifest = lib.toManifest(contract);
  return { root, configPath, contract, manifest, hash: await lib.contractHash(manifest), fixtures: mod.fixtures };
}

export type Lock = { version: string; hash: string; manifest: ContractManifest; quality?: number; pushedAt?: string };

const readJson = <T>(p: string): T | null => (existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as T) : null);
const writeJson = (p: string, v: unknown) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, `${JSON.stringify(v, null, 2)}\n`);
};

export const files = (root: string) => ({
  review: join(root, PRODUCT.reviewFile),
  lock: join(root, PRODUCT.lockFile),
  introspected: join(root, ".bisque/introspect.json"),
});

export const readReview = (root: string) => readJson<ReviewRecord>(files(root).review);
export const writeReview = (root: string, r: ReviewRecord) => writeJson(files(root).review, r);
export const readLock = (root: string) => readJson<Lock>(files(root).lock);
export const writeLock = (root: string, l: Lock) => writeJson(files(root).lock, l);
export const readIntrospected = (root: string) => readJson<Introspected>(files(root).introspected);
export const writeIntrospected = (root: string, i: Introspected) => writeJson(files(root).introspected, i);
export { readJson, writeJson };
