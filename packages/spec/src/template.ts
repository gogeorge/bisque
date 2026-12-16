import { z } from "zod";
import { problem, type Problem, type Role } from "@bisquejs/core";
import type { ContractDiff, ContractManifest } from "@bisquejs/contract";
import { DraftSchema, type ArgExpr, type Draft } from "./schema";
import { migrateDraft } from "./migrate";
import { validateDraft, viewsOf } from "./validate";

/**
 * Templates: a saved spec shared beyond its tenant, e.g. in a host's gallery
 * of views other workspaces can add. A spec is pure data that every host
 * re-validates against its own contract and the installer's role, and that
 * runs on the installer's own data, so sharing one is not sharing code.
 *
 * What a template can carry from its author's tenant is text: titles,
 * labels and the literal values in filters ("Metro", "TABAC"). Those may be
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

/** Keys whose text a template publishes: titles, labels and the names of parts a board leaves out. */
const DISPLAY_KEYS = new Set(["title", "label", "what"]);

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
  // Literals in filters (the query's, merged queries' and measures'), and in highlight rules.
  const views = viewsOf(draft.body).map((v) => v.spec);
  const conds = views.flatMap((v) => [v.data, ...(v.combine ?? []).map((c) => c.data)].flatMap((q) => [...(q.where ?? []), ...(q.measures ?? []).flatMap((x) => x.where ?? [])]));
  for (const c of [...conds, ...views.flatMap((v) => (v.highlight ?? []).map((h) => [h.field, h.op, h.value] as const))]) {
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
  for (const b of views) {
    if (b.onClick) Object.values(b.onClick.args).forEach(walkArgs);
    if (b.component === "actionTable") Object.values(b.encode.action.args).forEach(walkArgs);
    if (b.component === "grid") for (const col of b.encode.columns) if (col.edit) Object.values(col.edit.args).forEach(walkArgs);
  }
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
