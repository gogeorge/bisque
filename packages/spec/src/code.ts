import { z } from "zod";
import { COUNT_BUCKETS, problem, type Problem, type Role } from "@bisquejs/core";
import { canAct, canExport, canRead, canTurbo, resourceLabel, slotTakesCode, type ContractManifest } from "@bisquejs/contract";
import { zodProblems } from "@bisquejs/ir";
import { localize, Title } from "./labels";
import { Placement, type Draft } from "./schema";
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
    /** What else the code may do; the runtime refuses anything not listed. */
    provides: z
      .object({
        /** Extension points on the host's own screens the code fills (`hooks` in bisque.app). */
        hooks: z.array(z.string()).max(8).optional(),
        /** Host layouts the code rearranges (`layout` in bisque.app). */
        layouts: z.array(z.string()).max(4).optional(),
        /** Page-context keys the code may set for the views around it (`bisque.emit`). */
        context: z.array(z.string()).max(6).optional(),
        /** Whether the code may ask the user for a file (`bisque.pickFile`). */
        files: z.boolean().optional(),
        /** Exports the code may make on a click (`bisque.download`, `copy`, `print`). */
        exports: z
          .array(z.enum(["download", "copy", "print"]))
          .max(3)
          .optional(),
      })
      .strict()
      .optional(),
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

/**
 * The slot an add-on goes in: code that runs in the background of every page
 * (filling hooks, rearranging layouts, offering commands, opening a dialog)
 * rather than drawing in one place. It needs a label, so users can find and
 * remove it.
 */
export const ADDON_SLOT = "@addon";
export const isAddon = (d: AnyDraft): boolean => isCodeDraft(d) && d.placement.slot === ADDON_SLOT;

/** What an artifact holds: a spec (L1) or code (L3, Bisque Turbo). */
export type AnyDraft = Draft | CodeDraft;

export const isCodeDraft = (d: AnyDraft | { kind?: unknown }): d is CodeDraft => (d as { kind?: unknown }).kind === "code";

/** An artifact's title in a locale, whichever layer it is. */
export function draftTitle(d: AnyDraft, locale: string, fallback: string): string {
  return localize(isCodeDraft(d) ? d.title : d.body.title, locale, fallback);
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
  else if (d.placement.slot !== ADDON_SLOT && !Object.values(m.slots).some(slotTakesCode))
    P.push(problem("placement.slot", "slot_kind", `this app takes code only as an add-on: use slot "${ADDON_SLOT}"`));
  if (!d.title[m.defaultLocale]) P.push(problem("title", "locale", `title needs ${m.defaultLocale}`));
  const slot = m.slots[d.placement.slot];
  if (d.placement.slot === ADDON_SLOT) {
    if (!d.placement.label?.[m.defaultLocale]) P.push(problem("placement.label", "schema", `an add-on needs a label in ${m.defaultLocale}`));
  } else if (!slot) P.push(problem("placement.slot", "unknown_slot", `unknown slot "${d.placement.slot}" (slots: ${[...Object.keys(m.slots), ADDON_SLOT].join(", ")})`));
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
  const pv = d.manifest.provides ?? {};
  (pv.hooks ?? []).forEach((h, i) => {
    if (!m.extensionPoints[h])
      P.push(problem(`manifest.provides.hooks.${i}`, "unknown_hook", `unknown hook "${h}" (hooks: ${Object.keys(m.extensionPoints).join(", ") || "none"})`));
  });
  (pv.layouts ?? []).forEach((l, i) => {
    if (!m.layouts?.[l])
      P.push(problem(`manifest.provides.layouts.${i}`, "unknown_layout", `unknown layout "${l}" (layouts: ${Object.keys(m.layouts ?? {}).join(", ") || "none"})`));
  });
  (pv.context ?? []).forEach((k, i) => {
    if (!m.context[k]) P.push(problem(`manifest.provides.context.${i}`, "context", `context "${k}" is not declared`));
  });
  (pv.exports ?? []).forEach((e, i) => {
    if (!canExport(m, opts.role, e === "print" ? "print" : "csv"))
      P.push(problem(`manifest.provides.exports.${i}`, "role_denied", `role ${opts.role} cannot ${e === "print" ? "print" : "export"} here`));
  });
  for (const [k, list] of Object.entries({ hooks: pv.hooks, layouts: pv.layouts, context: pv.context, exports: pv.exports }))
    if (list && new Set(list).size !== list.length) P.push(problem(`manifest.provides.${k}`, "schema", `${k} lists an entry twice`));
  if (d.placement.slot === ADDON_SLOT && !pv.hooks?.length && !pv.layouts?.length && !/\bcommands\s*:/.test(d.source) && !/\bview\s*[:(]/.test(d.source))
    P.push(problem("manifest.provides", "schema", "an add-on fills hooks, rearranges a layout, offers commands or has a view to open"));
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
  const pv = d.manifest.provides ?? {};
  const provides: string[] = [
    ...(pv.hooks ?? []).map((h) => `Adds to the app's own screen: ${m.extensionPoints[h]?.label ?? h}`),
    ...(pv.layouts ?? []).map((l) => `Rearranges: ${m.layouts?.[l]?.label ?? l} (sections the app requires stay)`),
    ...(pv.context ?? []).map((k) => `Can set ${m.context[k]?.label ?? k} for the views around it, when you click`),
    ...(pv.files ? ["Can read a file you choose; it stays in this browser"] : []),
    ...(pv.exports?.length ? [`Can ${pv.exports.map((e) => (e === "download" ? "download" : e === "copy" ? "copy" : "print")).join(", ")} what it shows, when you click`] : []),
  ];
  return {
    title: localize(d.title, locale, m.defaultLocale),
    lines: [
      `Custom code (Bisque Turbo), ${lines} line${lines === 1 ? "" : "s"}.`,
      "It runs in an isolated interpreter in this browser: no network, no access to the page or your session. The app checks everything it reads and changes; what it draws is up to the code.",
    ],
    reads: d.manifest.reads.map((r) => resourceLabel(m, r)),
    changes: d.manifest.acts.map((a) => intentText(m, a, locale)),
    provides,
    /** Always true of code: it may keep up to 64 KB of its own notes for you, saved with it. */
    memory: "It can remember its own settings and notes for you, saved with it (up to 64 KB).",
    placed:
      d.placement.slot === ADDON_SLOT ? `as an add-on "${label ?? ""}" that works across the app` : label ? `as a page "${label}"` : slot?.label ? slot.label : d.placement.slot,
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
export const CODE_PHASES = ["compile", "load", "view", "event", "hook"] as const;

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
  "manifest": {
    "reads": [every resource any query touches], "acts": [every intent the code runs],
    "provides": {                                   // optional; list only what the code uses
      "hooks": [extension points it fills], "layouts": [layouts it rearranges], "context": [context keys it sets],
      "files": true,                                // if it calls bisque.pickFile
      "exports": ["download" | "copy" | "print"]    // the export calls it makes
    }
  },
  "placement": { "slot": "<a slot that accepts spec, page or code>", "label": { "<locale>": "≤40 chars" } }   // label only for page slots
}

For something that changes the app's own screens rather than drawing in one place (a new column, a row colour, a rearranged page, a keyboard shortcut), use the add-on placement: { "slot": "@addon", "label": { "<locale>": "≤40 chars" } }. An add-on runs across the app; its label is how the user finds and removes it.

The source is plain JavaScript (ES2023 scripts: no import/export, no TypeScript, no JSX). It runs in an isolated interpreter in the user's browser. There is no window, document, DOM, fetch, setTimeout, storage or network; do not use them. Everything goes through two globals, h and bisque:

bisque.app({
  state: { ... },                                   // optional initial state
  async load(state) { return { rows: await bisque.query(<query>) }; },   // optional; runs on mount, when page context or the app's data changes, and on bisque.reload(); what it returns is merged into state
  view(state) { return h("div", { class: "box" }, "…"); },              // synchronous, pure: called after every change; required unless this is an add-on
  css: ".box { display: grid; gap: 8px }",          // optional stylesheet, scoped to this artifact
  hooks: { "<point>": { label: "Risk", value(row, index, state) { return row.total > 100 ? "high" : "low"; } } },   // optional; one value per row, of the point's return type
  layout: { "<layout id>": (state) => ({ order: ["b", "a"], hidden: ["c"], labels: { a: "…" } }) },   // optional
  commands: { flag: { label: "Flag the top row", keys: "mod+shift+f", run(state) { … } } },        // optional; shown in the host's command list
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

Memory: bisque.store.get(key), .set(key, json), .delete(key), .keys(), .clear(). Up to 64 KB of JSON kept for this user with this artifact (saved settings, notes, a last choice, a running tally); it survives reloads. Never put rows from queries in memory: query them again. While previewing, memory starts empty and is not saved.
Time: bisque.every(seconds, fn) and bisque.after(seconds, fn) return an id; bisque.clear(id) stops it. At least 0.5 s, at most 10 timers; they pause while the artifact is off screen (bisque.visible).
Hooks: for each row of the host's own table or list (only the fields the reference lists) the host calls value and draws what it returns: text ≤120 chars, a number, true/false or one of the listed words; anything else shows nothing. value is synchronous: compute from the row and state (load other data in load).
Layouts: return an arrangement of the layout's sections; required sections are never hidden; unknown ids are ignored.
After a click, keypress or command (within 10 seconds), code may also:
  bisque.actAll([{ intent, args }, …]) → one confirmation for up to 4 steps in order (stops at the first that fails);
  bisque.emit(key, value) sets a page-context key the views around it read (a selected month, a filter);
  bisque.pickFile({ accept: ".csv" }) → Promise<{ name, size, rows?, columns?, json?, text? } | null>; CSV/TSV arrive as rows, JSON parsed, other text as text; the file never leaves the browser;
  bisque.download("name.csv", rows | text), bisque.copy(text), bisque.print();
  bisque.open() shows this artifact's view in a host dialog (for add-ons with a view).
Canvas: h("canvas", { width, height, paint: [["fillStyle", "#246"], ["fillRect", x, y, w, h], ["beginPath"], ["arc", x, y, r, 0, 6.283], ["fill"], ["fillText", "label", x, y], …] }) for large charts (paint commands are 2D context method names or property assignments; no images).
Icons: h("icon", { name: "check", size: 16, title?: "Done" }) for built-in icons: plus minus x check arrow-up arrow-down arrow-left arrow-right chevron-up chevron-down chevron-left chevron-right search star alert info clock calendar trash edit filter download upload copy dot box truck chart bell user home note (and any the host adds).

Limits: one second of computation per call, 32 MB of memory, 5,000 nodes per view, 20 queries per load. If the code throws, the user sees "This view could not be drawn"; in the preview you get the error's kind and line, never its message (it could quote the user's data), and you may propose a fix.

Rules for code: prefer a spec when the catalog can do it; write small, readable code; handle empty results (show a short message); round numbers for display; label everything in the user's locale; never hard-code record values you have not been given in shared lookup values; never try to reach anything outside the bisque API.`;
