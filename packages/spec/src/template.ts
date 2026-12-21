import { z } from "zod";
import { problem, type Problem, type Role } from "@bisquejs/core";
import { resolveFeatures, type ContractDiff, type ContractManifest } from "@bisquejs/contract";
import { COMPARE_OPS, MATCH_OP, SET_OPS, TEXT_OPS } from "@bisquejs/ir";
import { DraftSchema } from "./schema";
import { migrateDraft } from "./migrate";
import { validateDraft } from "./validate";
import { CodeDraftSchema, isCodeDraft, validateCodeDraft, type AnyDraft } from "./code";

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
 *
 * A template may also carry a code artifact (Bisque Turbo). Its source is
 * published as written, and every installer's host runs it under the
 * installer's own contract, role and limits, as it runs the installer's own
 * code: the source can show something wrong, never reach more.
 */
export const TemplateSchema = z
  .object({
    format: z.literal(1),
    kind: z.literal("template"),
    app: z.string().min(1).max(80),
    /** The contract version the template was made against. */
    contractVersion: z.string().max(40),
    draft: z.union([DraftSchema, CodeDraftSchema]),
  })
  .strict();
export type Template = z.infer<typeof TemplateSchema>;

/** Strips everything tenant-specific: owner, history, revision, visibility. Only the draft travels. */
export function toTemplate(draft: AnyDraft, m: ContractManifest): Template {
  return { format: 1, kind: "template", app: m.app, contractVersion: m.version, draft: structuredClone(draft) };
}

export type TemplateDisclosure = {
  /** Titles and labels, in every locale. */
  text: string[];
  /** Literal values the query filters on or passes to actions; for code, the strings written in its source. */
  values: string[];
  /** For code: the source is published as written. */
  code?: { chars: number; lines: number };
};

/** Keys whose text a template publishes: titles, labels, label cases and the names of parts a board leaves out. */
const DISPLAY_KEYS = new Set(["title", "label", "what", "then", "else"]);
const OPS = new Set([...COMPARE_OPS, ...SET_OPS, ...TEXT_OPS, MATCH_OP]);

/**
 * Every piece of text a template would publish, for the author's consent:
 * display text, and the literal values written into it anywhere (filters at
 * any depth, having, steps, label cases, highlights, select options, click
 * and action arguments).
 */
export function templateDisclosure(draft: AnyDraft): TemplateDisclosure {
  if (isCodeDraft(draft)) {
    const text = [...Object.values(draft.title), ...Object.values(draft.placement.label ?? {})];
    const values = new Set<string>();
    for (const m of draft.source.matchAll(/(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g)) if (m[2].trim() && values.size < 200) values.add(m[2].slice(0, 120));
    return { text: [...new Set(text)], values: [...values], code: { chars: draft.source.length, lines: draft.source.split("\n").length } };
  }
  const text = new Set<string>();
  const values = new Set<string>();
  const literal = (raw: unknown) => {
    for (const x of Array.isArray(raw) ? raw : [raw]) if (typeof x === "string") values.add(x);
  };
  const walk = (v: unknown, display: boolean, key = "") => {
    if (typeof v === "string") {
      if (display) text.add(v);
      return;
    }
    if (Array.isArray(v)) {
      // A comparison: [field, op, value].
      if (v.length === 3 && typeof v[0] === "string" && OPS.has(v[1])) return literal(v[2]);
      return v.forEach((x) => walk(x, display, key));
    }
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    if ("literal" in o) return literal(o.literal);
    if (typeof o.template === "string") text.add(o.template);
    // A highlight rule; a select's option; a select's default.
    if ("op" in o && "field" in o && "value" in o) literal(o.value);
    if (key === "options" && "value" in o) literal(o.value);
    if (o.control === "select" || o.control === "text") literal(o.default);
    for (const [k, x] of Object.entries(o)) walk(x, display || DISPLAY_KEYS.has(k), k);
  };
  walk(draft.body, false);
  walk(draft.placement, false);
  return { text: [...text], values: [...values] };
}

export type TemplateImport = { ok: boolean; problems: Problem[]; draft?: AnyDraft; migrated: boolean };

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
  if (isCodeDraft(t.draft)) {
    if (resolveFeatures(m).codeTemplates === "off") return { ok: false, migrated: false, problems: [problem("draft", "deferred", "this app does not take code templates")] };
    // Code is not rewritten for renames: a renamed field shows as a refused query in the preview, and the user can ask for a fix.
    const v = validateCodeDraft(t.draft, m, { role: opts.role });
    return { ok: v.ok, problems: v.problems, draft: v.draft, migrated: false };
  }
  const migrated = opts.renames ? migrateDraft(t.draft, opts.renames) : null;
  const v = validateDraft(migrated ?? t.draft, m, { role: opts.role });
  return { ok: v.ok, problems: v.problems, draft: v.draft, migrated: !!migrated };
}
