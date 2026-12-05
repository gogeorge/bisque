import type { ReviewRecord } from "@crasi/bisque-cli/review";
import { type ContractModel, sampleModel } from "./model";

/**
 * The playground's saved work, in this browser. The dashboard reads it to
 * bring a contract into an app, and writes it to open an app's contract in
 * the playground.
 */
export const PLAYGROUND_STORE = "bisque.site.playground.v1";
export type PlaygroundSaved = { model: ContractModel; signed: ReviewRecord | null };

/** What the playground holds, or null when nothing was saved yet. */
export function readPlayground(): PlaygroundSaved | null {
  try {
    const raw = localStorage.getItem(PLAYGROUND_STORE);
    if (raw) {
      const s = JSON.parse(raw) as Partial<PlaygroundSaved>;
      if (s.model && Array.isArray(s.model.resources)) return { model: s.model, signed: s.signed ?? null };
    }
  } catch {
    // Private mode or old data.
  }
  return null;
}

export const loadPlayground = (): PlaygroundSaved => readPlayground() ?? { model: sampleModel(), signed: null };

export function savePlayground(s: PlaygroundSaved) {
  try {
    localStorage.setItem(PLAYGROUND_STORE, JSON.stringify(s));
  } catch {
    // Not saved, but the page still works.
  }
}
