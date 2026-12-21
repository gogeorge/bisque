import { chmod, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { TokenClaims } from "@bisquejs/core";
import type { AnyDraft } from "@bisquejs/spec";
import type { ModelMessage, ModelRequest } from "./model";

/**
 * A proposal waiting for its diagnostics round: the conversation so far, so a
 * repair turn can continue it. Plain JSON, so a host running the conductor on
 * serverless functions can keep it in its own database.
 */
export type OpenProposal = {
  claims: TokenClaims;
  /** The contract the proposal was made against; the manifest is read back from the registry. */
  contract: { app: string; hash: string };
  system: ModelRequest["system"];
  messages: ModelMessage[];
  toolUseId: string;
  /** A spec, or code under Bisque Turbo. */
  draft: AnyDraft;
  repairsLeft: number;
  /** Whether the chat had /turbo on when this code proposal was made: the repair turn keeps the same features. */
  turbo?: boolean;
  /** Epoch milliseconds. */
  expires: number;
};

/**
 * Where open proposals wait. In memory by default, which is enough for one
 * instance: losing one only means its preview gets no repair turn, since
 * diagnostics are best effort. Several instances need a store they share.
 * Implementations must return plain JSON values, and the conductor checks
 * `expires` itself, so purging is only housekeeping.
 */
export interface ProposalStore {
  get(id: string): Promise<OpenProposal | undefined>;
  put(id: string, p: OpenProposal, now: number): Promise<void>;
  delete(id: string): Promise<void>;
}

export function memoryProposals(max = 10_000): ProposalStore {
  const open = new Map<string, OpenProposal>();
  return {
    get: async (id) => open.get(id),
    async put(id, p, now) {
      for (const [k, v] of open) if (v.expires < now) open.delete(k);
      open.set(id, p);
      // A Map iterates oldest first, so the oldest open proposal goes first.
      for (const k of open.keys()) {
        if (open.size <= max) break;
        open.delete(k);
      }
    },
    delete: async (id) => void open.delete(id),
  };
}

/** The name hosts built against the canon-integration branch used. */
export const memoryProposalStore = memoryProposals;

/** Ids reach this store from a URL, so anything else is refused before it can name a path. */
const SAFE_ID = /^p_[0-9a-f-]{36}$/;
const PURGE_EVERY_MS = 60_000;

/**
 * One owner-only file per proposal, for surviving restarts or sharing a
 * volume between instances. These files hold the user's prompts and the
 * shared values until the proposal expires, so keep the directory private.
 */
export function fileProposals(dir: string): ProposalStore {
  const path = (id: string) => join(dir, `${id}.json`);
  let ready: Promise<unknown> | null = null;
  let lastPurge = 0;
  const purge = async (now: number) => {
    if (now - lastPurge < PURGE_EVERY_MS) return;
    lastPurge = now;
    for (const f of await readdir(dir)) {
      const file = join(dir, f);
      try {
        if ((JSON.parse(await readFile(file, "utf8")) as OpenProposal).expires < now) await rm(file, { force: true });
      } catch {
        // Another instance removed it, or it is mid-write: the next purge decides.
      }
    }
  };
  return {
    async get(id) {
      if (!SAFE_ID.test(id)) return undefined;
      try {
        return JSON.parse(await readFile(path(id), "utf8")) as OpenProposal;
      } catch {
        return undefined;
      }
    },
    async put(id, p, now) {
      if (!SAFE_ID.test(id)) throw new Error(`bad proposal id ${id}`);
      ready ??= mkdir(dir, { recursive: true, mode: 0o700 }).then(() => chmod(dir, 0o700));
      await ready;
      await writeFile(path(id), JSON.stringify(p), { mode: 0o600 });
      await purge(now);
    },
    async delete(id) {
      if (SAFE_ID.test(id)) await rm(path(id), { force: true });
    },
  };
}
