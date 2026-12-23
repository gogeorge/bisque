import { z } from "zod";
import { COUNT_BUCKETS, problem, type Problem, type Role } from "@bisquejs/core";
import { canAct, canRead, canTurbo, resourceLabel, slotTakesCode, type ContractManifest } from "@bisquejs/contract";
import { zodProblems } from "@bisquejs/ir";
import { localize, Title } from "./labels";
import { Placement, type Draft } from "./schema";
import type { PatchDraft } from "./patch";
import { unsafeTextProblems } from "./validate";

/**
 * Bisque Turbo: artifacts written as code (layer L3).
 *
 * A code draft is JavaScript the model writes against the contract. It runs
 * in `@bisquejs/turbo`'s interpreter in the user's browser, which has no
 * DOM, network, timers, storage or cookies: its only way out is a bridge
 * whose every call the host checks exactly as it checks a spec (declared
 * reads under the user's role, declared intents with schema-checked
 * arguments and the host confirm). The host cannot know what the code will
 * draw, so a turbo artifact can show something wrong; it cannot read, write
 * or send anything a spec could not.
 */

/** Longest source a code draft may carry, in characters. */
export const CODE_MAX_CHARS = 60_000;

export const CodeManifestSchema = z
  .object({
    /** Every resource a query in the code may touch. The runtime refuses any other. */
    reads: z.array(z.string()).max(12),
    /** Every intent the code may run. The runtime refuses any other. */
    acts: z.array(z.string()).max(12),
  })
  .strict();
export type CodeManifest = z.infer<typeof CodeManifestSchema>;

export const CodeDraftSchema = z
  .object({
    kind: z.literal("code"),
    title: Title,
    /** Plain JavaScript (no modules, no JSX) against the `bisque` global; see TURBO_GUIDE. */
    source: z.string().min(1).max(CODE_MAX_CHARS),
    manifest: CodeManifestSchema,
    placement: Placement,
  })
  .strict();
export type CodeDraft = z.infer<typeof CodeDraftSchema>;

/** What an artifact holds: a spec (L1), a patch to the host's own screens (L2) or code (L3, Bisque Turbo). */
export type AnyDraft = Draft | PatchDraft | CodeDraft;

export const isCodeDraft = (d: AnyDraft | { kind?: unknown }): d is CodeDraft => (d as { kind?: unknown }).kind === "code";

/** An artifact's title in a locale, whichever layer it is. */
export function draftTitle(d: AnyDraft, locale: string, fallback: string): string {
  return localize(d.kind === "spec" ? d.body.title : d.title, locale, fallback);
}

export type CodeValidation = { ok: boolean; problems: Problem[]; draft?: CodeDraft };

/**
 * Host-side checks for a code draft (P2), the same in the conductor and the
 * composer. They cover what can be known before the code runs: the slot,
 * the role, and that every declared read and act exists and is allowed. The
 * runtime enforces the rest on every call.
 */
export function validateCodeDraft(input: unknown, m: ContractManifest, opts: { role: Role }): CodeValidation {
  const P: Problem[] = [];
  const parsed = CodeDraftSchema.safeParse(input);
  if (!parsed.success) return { ok: false, problems: zodProblems(parsed.error) };
  const d = parsed.data;
  // Titles and labels are shown by the host outside the sandbox: no HTML, CSS or URLs (Invariant 7).
  P.push(...unsafeTextProblems({ title: d.title, placement: d.placement }));
  if (!canTurbo(m)) P.push(problem("kind", "slot_kind", "this app does not take code artifacts"));
  if (!d.title[m.defaultLocale]) P.push(problem("title", "locale", `title needs ${m.defaultLocale}`));
  const slot = m.slots[d.placement.slot];
  if (!slot) P.push(problem("placement.slot", "unknown_slot", `unknown slot "${d.placement.slot}" (slots: ${Object.keys(m.slots).join(", ")})`));
  else {
    if (!slotTakesCode(slot)) {
      const codeSlots = Object.entries(m.slots)
        .filter(([, s]) => slotTakesCode(s))
        .map(([id]) => id);
      P.push(problem("placement.slot", "slot_kind", `slot ${d.placement.slot} does not accept code (slots that do: ${codeSlots.join(", ") || "none"})`));
    }
    if (slot.accepts.includes("page") && !slot.accepts.includes("spec") && !d.placement.label?.[m.defaultLocale])
      P.push(problem("placement.label", "schema", `a page in ${d.placement.slot} needs a label in ${m.defaultLocale}`));
  }
  d.manifest.reads.forEach((r, i) => {
    if (!m.resources[r]) P.push(problem(`manifest.reads.${i}`, "unknown_resource", `unknown resource "${r}"`));
    else if (!canRead(m, opts.role, r)) P.push(problem(`manifest.reads.${i}`, "role_denied", `role ${opts.role} cannot read ${r}`));
  });
  d.manifest.acts.forEach((a, i) => {
    if (!m.intents[a]) P.push(problem(`manifest.acts.${i}`, "unknown_intent", `unknown intent "${a}"`));
    else if (!canAct(m, opts.role, a)) P.push(problem(`manifest.acts.${i}`, "role_denied", `role ${opts.role} cannot use ${a}`));
  });
  if (new Set(d.manifest.reads).size !== d.manifest.reads.length) P.push(problem("manifest.reads", "schema", "reads lists a resource twice"));
  if (new Set(d.manifest.acts).size !== d.manifest.acts.length) P.push(problem("manifest.acts", "schema", "acts lists an intent twice"));
  if (!/\bbisque\s*\.\s*app\s*\(/.test(d.source)) P.push(problem("source", "schema", "the source must call bisque.app({ view }) once"));
  return { ok: P.length === 0, problems: P, draft: d };
}

/**
 * Card text for a code draft, written by the host (Invariant 4). The host
 * cannot read intent out of code, so it says what the code may reach, which
 * it enforces, and says plainly that what it draws is the code's own.
 */
export function describeCodeDraft(d: CodeDraft, m: ContractManifest, opts: { locale?: string } = {}) {
  const locale = opts.locale ?? m.defaultLocale;
  const lines = d.source.split("\n").length;
  const slot = m.slots[d.placement.slot];
  const label = d.placement.label ? localize(d.placement.label, locale, m.defaultLocale) : undefined;
  return {
    title: localize(d.title, locale, m.defaultLocale),
    lines: [
      `Custom code (Bisque Turbo), ${lines} line${lines === 1 ? "" : "s"}.`,
      "It runs in an isolated interpreter in this browser: no network, no access to the page or your session. The app checks everything it reads and changes; what it draws is up to the code.",
    ],
    reads: d.manifest.reads.map((r) => resourceLabel(m, r)),
    changes: d.manifest.acts.map((a) => intentText(m, a, locale)),
    placed: label ? `as a page "${label}"` : slot?.label ? slot.label : d.placement.slot,
    gaps: [] as { what: string; why: string }[],
  };
}

function intentText(m: ContractManifest, intent: string, locale: string): string {
  const i = m.intents[intent];
  const label = typeof i?.label === "string" ? i.label : (i?.label?.[locale] ?? i?.label?.[m.defaultLocale] ?? intent);
  return `${label}${i?.policy === "confirm" ? " (asks you first)" : ""}`;
}

// ── Diagnostics (P1 exception b, for code) ─────────────────────────────────

/** Error kinds a preview may report. A fixed list: an error's message can quote data, so it never leaves the browser after data loads. */
export const CODE_ERROR_NAMES = ["SyntaxError", "TypeError", "ReferenceError", "RangeError", "Error", "Timeout", "OutOfMemory", "TooLarge", "Refused", "NoView"] as const;
export const CODE_PHASES = ["compile", "load", "view", "event"] as const;

/**
 * What a code preview may tell the conductor: the phase and kind of the
 * first error, its line in the source, problem codes of refused calls
 * (never their messages, which can echo values), and bucketed counts. Only
 * a compile error carries its message: compiling happens before any data is
 * loaded, so it can only quote the source the model wrote.
 */
export const CodeDiagnosticsSchema = z
  .object({
    kind: z.literal("code"),
    proposal: z.string().max(64),
    error: z
      .object({
        phase: z.enum(CODE_PHASES),
        name: z.enum(CODE_ERROR_NAMES),
        line: z.number().int().min(1).max(20_000).optional(),
        message: z.string().max(200).optional(),
      })
      .strict()
      .optional(),
    refused: z
      .array(
        z.enum([
          "schema",
          "unknown_resource",
          "unknown_field",
          "undeclared_join",
          "undeclared_read",
          "aggregate_only",
          "role_denied",
          "limit",
          "type",
          "unknown_intent",
          "undeclared_act",
          "unknown_param",
          "scope",
        ]),
      )
      .max(5)
      .optional(),
    rows: z.enum(COUNT_BUCKETS),
    nodes: z.enum(COUNT_BUCKETS),
  })
  .strict()
  .refine((d) => !d.error?.message || d.error.phase === "compile", { message: "only a compile error carries a message" });
export type CodeDiagnostics = z.infer<typeof CodeDiagnosticsSchema>;

/** Why a code preview needs another try, or null when it ran and drew something. */
export function codeRepairReason(d: CodeDiagnostics): string | null {
  if (d.error) return `the code failed (${d.error.phase}, ${d.error.name}${d.error.line ? ` at line ${d.error.line}` : ""}${d.error.message ? `: ${d.error.message}` : ""})`;
  if (d.refused?.length) return `the host refused a query or action (${d.refused.join(", ")})`;
  if (d.nodes === "0") return "the view drew nothing";
  return null;
}

// ── The model's guide ──────────────────────────────────────────────────────

export const TURBO_GUIDE = `## Code format (propose_code.draft): Bisque Turbo

Use propose_code when the context says turbo: on (the user typed /turbo to ask for code) and the user asks for a view or tool. Code can draw anything (custom layouts, any chart in SVG, calculators, multi-step tools, games of numbers) where a spec is limited to its catalog. Stay inside the contract: code reads and changes exactly what a spec could.

{
  "kind": "code",
  "title": { "<locale>": "≤80 chars", ... one entry per host locale },
  "source": "<JavaScript, at most 60,000 characters>",
  "manifest": { "reads": [every resource any query touches], "acts": [every intent the code runs] },
  "placement": { "slot": "<a slot that accepts spec, page or code>", "label": { "<locale>": "≤40 chars" } }   // label only for page slots
}

The source is plain JavaScript (ES2023 scripts: no import/export, no TypeScript, no JSX). It runs in an isolated interpreter in the user's browser. There is no window, document, DOM, fetch, setTimeout, storage or network; do not use them. Everything goes through two globals, h and bisque:

bisque.app({
  state: { ... },                                   // optional initial state
  async load(state) { return { rows: await bisque.query(<query>) }; },   // optional; runs on mount, when page context or the app's data changes, and on bisque.reload(); what it returns is merged into state
  view(state) { return h("div", { class: "box" }, "…"); },              // required, synchronous, pure: called after every change
  css: ".box { display: grid; gap: 8px }",          // optional stylesheet, scoped to this artifact
});

h(tag, props, ...children) builds a node. Children: strings, numbers, nodes, arrays; null, false and undefined are skipped.
Tags: div span p h1 h2 h3 h4 h5 h6 ul ol li dl dt dd table thead tbody tfoot tr th td caption colgroup col section header footer article aside nav main figure figcaption blockquote strong em small b i u s mark sub sup code pre kbd br hr label button input select option optgroup textarea form fieldset legend details summary progress meter output time abbr, and SVG: svg g path rect circle ellipse line polyline polygon text tspan defs linearGradient radialGradient stop clipPath mask pattern marker title desc.
Props: class, id, style (object { width: "40%", color: "#b00" } or a string), title, role, tabindex, aria-*, data-*, value, checked, disabled, readonly, placeholder, type, min, max, step, name, for, colspan, rowspan, selected, multiple, rows, cols, open, and SVG attributes (viewBox, d, x, y, dx, dy, width, height, cx, cy, r, rx, ry, x1, y1, x2, y2, points, fill, stroke, stroke-width, stroke-dasharray, stroke-linecap, transform, opacity, fill-opacity, text-anchor, dominant-baseline, font-size, font-weight, offset, stop-color, gradientTransform, preserveAspectRatio, …).
Events: onClick, onDblClick, onInput, onChange, onSubmit, onKeyDown, onKeyUp, onMouseEnter, onMouseLeave, onFocus, onBlur. Handlers receive { value, checked, key } and may be async. A form's onSubmit never reloads anything.
No links, images, iframes, scripts or URLs: href, src and anything with url(…), @import or @font-face are dropped. Styling is otherwise yours (grid, flex, position, transitions, @keyframes, @media); the artifact is clipped to its own box. Use the CSS variables --bq-accent, --bq-bad, --bq-warn, --bq-good, --bq-muted and --bq-border to match the app.

bisque.query(<query>) → Promise<array of row objects keyed by output column>. <query> is the query format above: same scan, join, where, groupBy, measures, having, bucket, orderBy and mandatory limit. Use literal values (compute them in code) instead of { "param": … }; { "today": n } works. Every touched resource must be in manifest.reads, and the user's role must be allowed to read it; the host refuses anything else and the promise rejects.
bisque.act(intent, args | [args, ...]) → Promise<{ ok, message }>. Runs a declared intent for each args object. The host checks the arguments against the intent's schema, the role, the batch size and the rate, and shows its own confirmation when the intent needs one; the user may cancel. Every intent must be in manifest.acts. While previewing, act returns { ok: false, message: "preview" } and changes nothing.
bisque.navigate(name, args) → true when the host opened the page (navigation names from the reference). Does nothing while previewing.
bisque.set(patch | state => patch) merges into state and redraws. bisque.reload() runs load again.
bisque.context: the slot's page context ({ month: "2026-10-01" }). bisque.locale, bisque.today ("YYYY-MM-DD"), bisque.preview (true while previewing), bisque.theme (the app's theme token values).
bisque.fmt.number(n, digits?), bisque.fmt.money(n), bisque.fmt.percent(ratio, digits?), bisque.fmt.date("YYYY-MM-DD"), bisque.fmt.month("YYYY-MM-DD").

Limits: one second of computation per call, 32 MB of memory, 5,000 nodes per view, 20 queries per load. If the code throws, the user sees "This view could not be drawn"; in the preview you get the error's kind and line, never its message (it could quote the user's data), and you may propose a fix.

Rules for code: write small, readable code; handle empty results (show a short message); round numbers for display; label everything in the user's locale; never hard-code record values you have not been given in shared lookup values; never try to reach anything outside the bisque API.`;
