import { z } from "zod";
import { problem, type Problem, type Role } from "@bisquejs/core";
import { canRead, extensionPoint, fieldLabel, resourceLabel, type ContractManifest, type SurfaceManifest } from "@bisquejs/contract";
import { Condition, isLeaf, testConditions, zodProblems, type Column, type IRCondition, type Row } from "@bisquejs/ir";
import { checkExpr, describeExpr, evalExpr, exprRefs, ExprSchema, type Expr } from "./expr";
import { Format, Label, localize, Title } from "./labels";
import { checkRowConds, describeConds } from "./pipeline";
import type { AnyDraft } from "./code";
import { Placement, TONES, type Tone } from "./schema";
import { unsafeTextProblems } from "./validate";

/**
 * Patches (layer L2): changes to the host's own screens, where the contract
 * offers them. Data, like a spec, and one of two things:
 *
 *   change   on a surface (a list of the host's items, such as its menu):
 *            hide, show, rename or reorder items
 *   cell     on an extension point (the rows of a host table): one computed
 *            number, label or tone per row
 *
 * The host draws its own screen and asks what the patches say, so a patch
 * cannot add markup, reach another part of the page or change data. Hiding
 * an item is tidying, not access control.
 */

const Id = z.string().min(1).max(80);

export const SurfaceChangeSchema = z
  .object({
    hide: z.array(Id).min(1).max(40).optional(),
    /** Shows items again that another patch hides. */
    show: z.array(Id).min(1).max(40).optional(),
    rename: z.record(Id, Label).optional(),
    /** These items first, in this order; the rest follow as they were. */
    order: z.array(Id).min(1).max(60).optional(),
  })
  .strict();
export type SurfaceChange = z.infer<typeof SurfaceChangeSchema>;

const When = z.array(Condition).min(1).max(6);
export const CellSchema = z.union([
  z.object({ value: ExprSchema, format: Format.optional() }).strict(),
  z
    .object({
      cases: z
        .array(z.object({ when: When, then: Label }).strict())
        .min(1)
        .max(8),
      else: Label.optional(),
    })
    .strict(),
  z
    .object({
      tones: z
        .array(z.object({ when: When, tone: z.enum(TONES) }).strict())
        .min(1)
        .max(6),
    })
    .strict(),
]);
export type Cell = z.infer<typeof CellSchema>;

export const PatchDraftSchema = z
  .object({
    kind: z.literal("patch"),
    /** What the change is called in the user's list; for a number or label cell, also its column heading. */
    title: Title,
    change: SurfaceChangeSchema.optional(),
    cell: CellSchema.optional(),
    /** `slot` is the surface or extension point. */
    placement: Placement,
  })
  .strict();
export type PatchDraft = z.infer<typeof PatchDraftSchema>;

export const isPatchDraft = (d: AnyDraft | { kind?: unknown }): d is PatchDraft => (d as { kind?: unknown }).kind === "patch";

const cellKind = (c: Cell) => ("value" in c ? "number" : "cases" in c ? "text" : "tone");
const cellConds = (c: Cell): readonly (readonly IRCondition[])[] => ("value" in c ? [] : "cases" in c ? c.cases.map((x) => x.when) : c.tones.map((x) => x.when));

function condFields(list: readonly IRCondition[]): string[] {
  return list.flatMap((c) => (isLeaf(c) ? [c[0]] : condFields("any" in c ? c.any : c.all)));
}

export type PatchValidation = { ok: boolean; problems: Problem[]; draft?: PatchDraft };

/** Host-side checks for a patch (P2), the same in the conductor and the composer. */
export function validatePatchDraft(input: unknown, m: ContractManifest, opts: { role: Role }): PatchValidation {
  const parsed = PatchDraftSchema.safeParse(input);
  if (!parsed.success) return { ok: false, problems: zodProblems(parsed.error) };
  const d = parsed.data;
  const P: Problem[] = [...unsafeTextProblems(d)];
  if (!d.title[m.defaultLocale]) P.push(problem("title", "locale", `title needs ${m.defaultLocale}`));
  const target = d.placement.slot;
  const surface = own(m.surfaces, target);
  const point = extensionPoint(m, target);
  if (surface) {
    if (!d.change || d.cell) P.push(problem("change", "schema", `${target} is a surface: a patch there has "change" and no "cell"`));
    else P.push(...changeProblems(d.change, surface, m));
  } else if (point) {
    if (!d.cell || d.change) P.push(problem("cell", "schema", `${target} is an extension point: a patch there has "cell" and no "change"`));
    else {
      if (cellKind(d.cell) !== point.returns) P.push(problem("cell", "type", `${target} takes ${CELL_WORDS[point.returns]}`));
      if (!canRead(m, opts.role, point.row)) P.push(problem("placement.slot", "role_denied", `role ${opts.role} cannot read ${point.row}`));
      P.push(...cellProblems(d.cell, m, point.row));
    }
  } else {
    const offered = patchTargets(m);
    P.push(problem("placement.slot", "unknown_slot", `"${target}" is not a surface or extension point (offered: ${offered.join(", ") || "none"})`));
  }
  return { ok: P.length === 0, problems: P, draft: d };
}

const own = <T>(o: Record<string, T> | undefined, k: string): T | undefined => (o && Object.hasOwn(o, k) ? o[k] : undefined);

const CELL_WORDS = { number: '{ "value": <formula> }', text: '{ "cases": [...] }', tone: '{ "tones": [...] }' } as const;

/** Every surface and extension point a patch may target. */
export function patchTargets(m: ContractManifest): string[] {
  return [...Object.keys(m.surfaces ?? {}), ...Object.keys(m.extensionPoints).filter((p) => extensionPoint(m, p))].sort();
}

/** Whether this app has anything a patch could change. */
export const canPatch = (m: ContractManifest): boolean => patchTargets(m).length > 0;

function changeProblems(c: SurfaceChange, s: SurfaceManifest, m: ContractManifest): Problem[] {
  const P: Problem[] = [];
  const known = (ids: readonly string[], path: string) => {
    ids.forEach((id, i) => {
      if (!Object.hasOwn(s.items, id)) P.push(problem(`${path}.${i}`, "unknown_field", `"${id}" is not an item here (items: ${s.order.join(", ")})`));
    });
    if (new Set(ids).size !== ids.length) P.push(problem(path, "schema", "an item is listed twice"));
  };
  const allowed = (op: "hide" | "rename" | "reorder", path: string) => {
    if (!s.allow.includes(op)) P.push(problem(path, "role_denied", `this surface does not let users ${op} items (allowed: ${s.allow.join(", ")})`));
  };
  if (!c.hide && !c.show && !c.order && !Object.keys(c.rename ?? {}).length) P.push(problem("change", "schema", "a change hides, shows, renames or reorders something"));
  if (c.hide || c.show) allowed("hide", "change.hide");
  known(c.hide ?? [], "change.hide");
  known(c.show ?? [], "change.show");
  (c.hide ?? []).forEach((id, i) => {
    if (own(s.items, id)?.required) P.push(problem(`change.hide.${i}`, "role_denied", `"${id}" is always shown and cannot be hidden`));
    if (c.show?.includes(id)) P.push(problem(`change.hide.${i}`, "schema", `"${id}" is both hidden and shown`));
  });
  if (c.rename) {
    allowed("rename", "change.rename");
    known(Object.keys(c.rename), "change.rename");
    for (const [id, l] of Object.entries(c.rename)) if (!l[m.defaultLocale]) P.push(problem(`change.rename.${id}`, "locale", `the new name needs ${m.defaultLocale}`));
  }
  if (c.order) {
    allowed("reorder", "change.order");
    known(c.order, "change.order");
  }
  return P;
}

function cellProblems(c: Cell, m: ContractManifest, resource: string): Problem[] {
  const P: Problem[] = [];
  const columns: Record<string, Column> = {};
  for (const [f, d] of Object.entries(m.resources[resource].fields)) columns[f] = { type: d.type, nullable: d.nullable };
  if ("value" in c) P.push(...checkExpr(c.value, { columns, params: {} }, "cell.value"));
  else {
    const key = "cases" in c ? "cases" : "tones";
    cellConds(c).forEach((when, i) => P.push(...checkRowConds(when, columns, {}, `cell.${key}.${i}.when`)));
  }
  if ("cases" in c) {
    for (const [i, x] of c.cases.entries()) if (!x.then[m.defaultLocale]) P.push(problem(`cell.cases.${i}.then`, "locale", `the label needs ${m.defaultLocale}`));
    if (c.else && !c.else[m.defaultLocale]) P.push(problem("cell.else", "locale", `the label needs ${m.defaultLocale}`));
  }
  // A cell shows one row's value, which is what an aggregate-only field must never do.
  for (const f of new Set(cellFields(c)))
    if (m.resources[resource].fields[f]?.disclose) P.push(problem("cell", "aggregate_only", `${resource}.${f} is aggregate only: a cell would show one record's value`));
  return P;
}

/** The row fields a cell reads. */
export function cellFields(c: Cell): string[] {
  return "value" in c ? exprRefs(c.value).cols : cellConds(c).flatMap(condFields);
}

// ── Applying ───────────────────────────────────────────────────────────────

export type SurfaceItem = {
  id: string;
  label: string;
  /** The host's own name for the item. Differs from `label` only when a patch renamed it. */
  original: string;
  hidden: boolean;
};

/** A surface's items after its patches, in order: the later patch wins. Invalid patches must be left out by the caller. */
export function applySurface(s: SurfaceManifest, changes: readonly SurfaceChange[], locale: string, fallback: string): SurfaceItem[] {
  let items: SurfaceItem[] = s.order.map((id) => {
    const i = s.items[id];
    const name = typeof i.label === "string" ? i.label : localize(i.label, locale, fallback) || id;
    return { id, label: name, original: name, hidden: false };
  });
  for (const c of changes) {
    items = items.map((x) => ({
      ...x,
      hidden: c.show?.includes(x.id) ? false : (c.hide?.includes(x.id) ?? false) || x.hidden,
      label: own(c.rename, x.id) ? localize(c.rename![x.id], locale, fallback) : x.label,
    }));
    const order = c.order;
    if (order) {
      const place = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
      items = [...items].sort((a, b) => place(a.id) - place(b.id));
    }
  }
  // Belt and braces: whatever a stored patch says, a required item stays.
  return items.map((x) => (s.items[x.id].required ? { ...x, hidden: false } : x));
}

export type CellValue = number | string | null;

/** One row's cell: a number, a label in the user's language, or a tone name. Null when the row does not say. */
export function evalCell(c: Cell, row: Row, opts: { today: string; locale: string; fallback: string }): CellValue {
  if ("value" in c) return evalExpr(c.value, { row, params: {}, today: opts.today });
  const holds = (when: readonly IRCondition[]) => testConditions(when, (f) => row[f] ?? null, { params: {}, today: opts.today });
  if ("tones" in c) return c.tones.find((x) => holds(x.when))?.tone ?? null;
  const label = c.cases.find((x) => holds(x.when))?.then ?? c.else;
  return label ? localize(label, opts.locale, opts.fallback) : null;
}

export const isTone = (v: unknown): v is Tone => (TONES as readonly unknown[]).includes(v);

// ── Describing (Invariant 4: the card text comes from code) ────────────────

const quote = (s: string) => `“${s}”`;

export function describePatchDraft(d: PatchDraft, m: ContractManifest, opts: { locale?: string } = {}) {
  const locale = opts.locale ?? m.defaultLocale;
  const text = (l: Record<string, string>) => localize(l, locale, m.defaultLocale);
  const target = d.placement.slot;
  const lines: string[] = [];
  let reads: string[] = [];
  const surface = own(m.surfaces, target);
  const point = extensionPoint(m, target);
  if (d.change && surface) {
    const c = d.change;
    const name = (id: string) => {
      const l = own(surface.items, id)?.label;
      return quote(typeof l === "string" ? l : l ? text(l) : id);
    };
    if (c.hide) lines.push(`Hides ${c.hide.map(name).join(", ")}.`);
    if (c.show) lines.push(`Shows ${c.show.map(name).join(", ")}.`);
    for (const [id, l] of Object.entries(c.rename ?? {})) lines.push(`Renames ${name(id)} to ${quote(text(l))}.`);
    if (c.order) lines.push(`Puts first: ${c.order.map(name).join(", ")}.`);
    if (c.hide) lines.push("Hiding only tidies the list. It does not take away access.");
  }
  if (d.cell && point) {
    const tools = {
      label: (f: string) => fieldLabel(m, point.row, f),
      param: (p: string) => p,
      value: (v: unknown) =>
        v && typeof v === "object" && "today" in v
          ? (v.today as number) === 0
            ? "today"
            : `today ${(v.today as number) > 0 ? "+" : "−"} ${Math.abs(v.today as number)} days`
          : typeof v === "number"
            ? v.toLocaleString("en-US")
            : String(v),
      text,
    };
    if ("value" in d.cell) lines.push(`Shows, for each row: ${describeExpr(d.cell.value as Expr, tools.label, tools.param)}.`);
    else if ("cases" in d.cell) {
      for (const c of d.cell.cases) lines.push(`Shows ${quote(text(c.then))} when ${describeConds(c.when, tools)}.`);
      if (d.cell.else) lines.push(`Otherwise shows ${quote(text(d.cell.else))}.`);
    } else for (const x of d.cell.tones) lines.push(`Marks the row ${TONE_WORDS[x.tone]} when ${describeConds(x.when, tools)}.`);
    reads = [resourceLabel(m, point.row)];
  }
  const label = surface?.label ?? point?.label;
  return { title: text(d.title), lines, reads, changes: [] as string[], placed: label ?? target };
}

const TONE_WORDS: Record<Tone, string> = { bad: "as bad (red)", warn: "as a warning (amber)", good: "as good (green)" };

// ── Migration ──────────────────────────────────────────────────────────────

/** Follows `renamedFrom` in a cell's fields. Surface changes name items, which have no renames. */
export function migratePatchDraft(d: PatchDraft, m: ContractManifest, renames: Record<string, Record<string, string>>): PatchDraft {
  const point = extensionPoint(m, d.placement.slot);
  const map = point && renames[point.row];
  if (!map || !d.cell) return d;
  const to = (f: string) => own(map, f) ?? f;
  const cond = (c: IRCondition): IRCondition =>
    isLeaf(c) ? ([to(c[0]), ...c.slice(1)] as unknown as IRCondition) : "any" in c ? { any: c.any.map(cond) } : { all: c.all.map(cond) };
  const expr = (e: unknown): unknown => {
    if (Array.isArray(e)) return e.map(expr);
    if (!e || typeof e !== "object") return e;
    return Object.fromEntries(Object.entries(e).map(([k, v]) => [k, ["col", "daysSince", "daysUntil"].includes(k) ? to(v as string) : expr(v)]));
  };
  const c = d.cell;
  const cell: Cell =
    "value" in c
      ? { ...c, value: expr(c.value) as Expr }
      : "cases" in c
        ? { ...c, cases: c.cases.map((x) => ({ ...x, when: x.when.map(cond) })) }
        : { tones: c.tones.map((x) => ({ ...x, when: x.when.map(cond) })) };
  return { ...d, cell };
}

// ── The model's guide ──────────────────────────────────────────────────────

export const PATCH_GUIDE = `## Patch format (propose_patch.draft)

Use propose_patch when the user wants to change the app's own screens rather than add a view: hide, rename or reorder items of a listed "surface", or add a computed column, label or row colour to a listed "extension point". Only listed surfaces and extension points can be changed, and only in the ways listed; for anything else on the app's own screens use explain_limit. A patch is for the user who asks. Hiding an item does not take access away; if the user wants to stop others from using something, use explain_limit.

{
  "kind": "patch",
  "title": { "<locale>": "≤80 chars" },            // a short name; for a number or label it is the column heading
  "placement": { "slot": "<the surface or extension point>" },
  "change": { "hide": ["<item>"], "show": ["<item>"], "rename": { "<item>": { "<locale>": "≤40 chars" } }, "order": ["<item>", ...] }   // surfaces only; include only what changes
  "cell": ...                                       // extension points only, by what the point returns:
}

- number: { "value": <formula over the row's fields>, "format": "number" | "money" | "percent" }, with the same formulas as derive: { "sub": [{ "col": "amount" }, { "col": "paid_amount" }] }, { "daysSince": "due_on" }.
- text: { "cases": [{ "when": [<conditions>], "then": { "<locale>": "≤40 chars" } }], "else": { ... } }; the first case that holds wins.
- tone: { "tones": [{ "when": [<conditions>], "tone": "bad" | "warn" | "good" }] }.

Conditions are [field, op, value] on the row's own fields, with any/all groups and { "today": n } for dates, as in a query's where but without match. order lists the items to put first; the rest keep their order. When a current patch is given, return the whole revised patch.`;
