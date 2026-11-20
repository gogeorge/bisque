import { z } from "zod";
import { problem, type Problem, type Role } from "@bisque/core";
import type { ContractDiff, ContractManifest } from "@bisque/contract";
import { DraftSchema, type ArgExpr, type Draft } from "./schema";
import { migrateDraft } from "./migrate";
import { validateDraft } from "./validate";

/**
 * Templates: a saved spec shared beyond its tenant, e.g. in a host's gallery
 * of views other workspaces can add. A spec is pure data that every host
 * re-validates against its own contract and the installer's role, and that
 * runs on the installer's own data, so sharing one is not sharing code.
 *
 * What a template can carry from its author's tenant is text: titles,
 * labels and the literal values in filters ("Alder Foods", "Brightway Markets"). Those may be
 * names of the author's customers, so {@link templateDisclosure} lists them
 * for the author to see before publishing.
 */
export const TemplateSchema = z
  .object({
    format: z.literal(1),
    kind: z.literal("template"),
    app: z.string().min(1).max(80),
    /** The contract version the template was made against. */
    contractVersion: z.string().max(40),
    draft: DraftSchema,
  })
  .strict();
export type Template = z.infer<typeof TemplateSchema>;

/** Strips everything tenant-specific: owner, history, revision, visibility. Only the draft travels. */
export function toTemplate(draft: Draft, m: ContractManifest): Template {
  return { format: 1, kind: "template", app: m.app, contractVersion: m.version, draft: structuredClone(draft) };
}

export type TemplateDisclosure = {
  /** Titles and labels, in every locale. */
  text: string[];
  /** Literal values the query filters on or passes to actions. */
  values: string[];
};

const DISPLAY_KEYS = new Set(["title", "label"]);

/** Every piece of text a template would publish, for the author's consent. */
export function templateDisclosure(draft: Draft): TemplateDisclosure {
  const text = new Set<string>();
  const values = new Set<string>();
  const walkDisplay = (v: unknown, display: boolean) => {
    if (typeof v === "string") {
      if (display) text.add(v);
      return;
    }
    if (Array.isArray(v)) return v.forEach((x) => walkDisplay(x, display));
    if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walkDisplay(x, display || DISPLAY_KEYS.has(k));
  };
  walkDisplay(draft.body, false);
  walkDisplay(draft.placement, false);
  for (const c of draft.body.data.where ?? []) {
    if (c.length < 3) continue;
    const raw = c[2];
    for (const x of Array.isArray(raw) ? raw : [raw]) if (typeof x === "string") values.add(x);
  }
  const walkArgs = (e: ArgExpr) => {
    if ("literal" in e)
      for (const x of Array.isArray(e.literal) ? e.literal : [e.literal]) {
        if (typeof x === "string") values.add(x);
      }
    else if ("template" in e) text.add(e.template);
    else if ("list" in e) e.list.forEach(walkArgs);
  };
  const b = draft.body;
  if (b.onClick) Object.values(b.onClick.args).forEach(walkArgs);
  if (b.component === "actionTable") Object.values(b.encode.action.args).forEach(walkArgs);
  if (b.component === "grid") for (const col of b.encode.columns) if (col.edit) Object.values(col.edit.args).forEach(walkArgs);
  return { text: [...text], values: [...values] };
}

export type TemplateImport = { ok: boolean; problems: Problem[]; draft?: Draft; migrated: boolean };

/**
 * Turns a template into a draft for this host and this user: same app,
 * renames applied, then the full host validation with the installer's role.
 * The result is previewed and saved like any proposal.
 */
export function fromTemplate(input: unknown, m: ContractManifest, opts: { role: Role; renames?: ContractDiff["renames"] }): TemplateImport {
  const parsed = TemplateSchema.safeParse(input);
  if (!parsed.success) return { ok: false, migrated: false, problems: parsed.error.issues.map((i) => problem(i.path.join("."), "schema", i.message)) };
  const t = parsed.data;
  if (t.app !== m.app) return { ok: false, migrated: false, problems: [problem("app", "schema", `this template is for ${t.app}, not ${m.app}`)] };
  const migrated = opts.renames ? migrateDraft(t.draft, opts.renames) : null;
  const v = validateDraft(migrated ?? t.draft, m, { role: opts.role });
  return { ok: v.ok, problems: v.problems, draft: v.draft, migrated: !!migrated };
}

/**
 * A template published inside one workspace: a member offers one of their
 * views, a workspace admin approves it, and then everyone in the workspace
 * can add it from the gallery. What is offered is a snapshot of the view at
 * the time, as a {@link Template}; later edits to the view do not change it
 * until its author offers it again.
 *
 * - `pending`: waiting for an admin. Seen by its author and by admins.
 * - `published`: in the gallery, for everyone in the workspace.
 * - `rejected`: not approved; `reason` tells the author why.
 * - `withdrawn`: taken back by its author, unpublished by an admin, or
 *   replaced by a newer version of the same view.
 */
export type TemplateStatus = "pending" | "published" | "rejected" | "withdrawn";

export type WorkspaceTemplate = {
  id: string;
  tenant: string;
  template: Template;
  status: TemplateStatus;
  /** What it is for, in the author's words. Plain text, at most 200 characters. */
  note?: string;
  submittedBy: string;
  /** Display name for attribution. Stored with the host, never sent to the conductor. */
  submittedByName?: string;
  submittedAt: string;
  /** The view it was taken from, and that view's revision then. */
  source?: { artifact: string; rev: number };
  /** The published template this one takes the place of once approved: an earlier version of the same view. */
  replaces?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  /** Why an admin did not approve it, for the author. At most 200 characters. */
  reason?: string;
};

/** The note and reason fields: one line of plain text each. */
export function cleanTemplateText(s: string | undefined): string | undefined {
  const out = (s ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  return out || undefined;
}
