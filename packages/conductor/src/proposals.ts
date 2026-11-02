import type { TokenClaims } from "@bisque/core";
import type { Draft } from "@bisque/spec";
import type { ModelMessage, ModelRequest } from "./model";

/**
 * A proposal kept open for its one diagnostics round (§6.8). Plain JSON, so
 * a host running the conductor on serverless functions can keep it in its
 * own database: an in-memory map is empty on the next instance.
 */
export type OpenProposal = {
  claims: TokenClaims;
  /** The contract the proposal was made against; the manifest is read back from the registry. */
  contract: { app: string; hash: string };
  system: ModelRequest["system"];
  messages: ModelMessage[];
  toolUseId: string;
  draft: Draft;
  repairsLeft: number;
  /** Epoch milliseconds. */
  expires: number;
};

export interface ProposalStore {
  get(id: string): Promise<OpenProposal | undefined>;
  set(id: string, p: OpenProposal): Promise<void>;
  delete(id: string): Promise<void>;
  /** Drop expired proposals. Optional: a database store can rely on a TTL index instead. */
  gc?(now: number): Promise<void>;
}

export function memoryProposalStore(): ProposalStore {
  const open = new Map<string, OpenProposal>();
  return {
    get: async (id) => open.get(id),
    set: async (id, p) => void open.set(id, structuredClone(p)),
    delete: async (id) => void open.delete(id),
    gc: async (now) => {
      for (const [k, v] of open) if (v.expires < now) open.delete(k);
    },
  };
}
