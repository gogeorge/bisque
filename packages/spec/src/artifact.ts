import type { ArtifactStatus, Visibility } from "@bisquejs/core";
import type { AnyDraft } from "./code";

/**
 * A saved artifact revision: a = (k, b, m, p, v) plus scope (Definition 2).
 * Holds a spec and its manifest, never data.
 */
export type Artifact = {
  id: string;
  /** Monotone revision number. Undo writes an old body forward as a new revision (P5). */
  rev: number;
  tenant: string;
  owner: string;
  /** Display name for attribution. Stored with the host, never sent to the conductor. */
  ownerName?: string;
  visibility: Visibility;
  status: ArtifactStatus;
  /** A spec (L1), a patch to the host's own screens (L2) or, with Bisque Turbo, code (L3). */
  draft: AnyDraft;
  contractVersion: string;
  /** Format of `draft`; independent of SDK versions. The layers are told apart by `draft.kind`. */
  format: 1;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
  /** Users who hid a workspace artifact for themselves. */
  hiddenBy?: string[];
  /** The prompt history that produced it, kept with the host so revising keeps context. */
  history?: { role: "user" | "assistant"; text: string }[];
};

/** `visibility` is absent on revisions saved before it was recorded. */
export type ArtifactRevision = Pick<Artifact, "id" | "rev" | "draft" | "updatedAt" | "updatedBy"> & Partial<Pick<Artifact, "visibility">>;
