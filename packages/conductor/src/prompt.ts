import { buildReference, sharedValuesSection, type ContractManifest, type SharedValues } from "@bisquejs/contract";
import { AUTOMATION_GUIDE, canPatch, CATALOG_LINE, PATCH_GUIDE, SPEC_GUIDE, TURBO_GUIDE } from "@bisquejs/spec";
import type { ModelTool } from "./model";

/**
 * Static instructions. Byte-stable: they sit in front of the cached
 * reference, and a changed byte would invalidate the cache for every host.
 */
const INSTRUCTIONS = `You are the authoring assistant built into a business application (the host). End users describe a view or a small tool they want, and you propose it as a declarative spec that the host validates, previews on the user's own data, and saves only when the user clicks Apply.

What you can see: the host's contract (resources, fields, references, glossary, intents, slots), lookup values the host chose to share, the user's words, and page context. You never see the host's records. Specs never run as code; when the host offers Bisque Turbo, code you propose runs only in an isolated interpreter in the user's browser, through the same checks as a spec. Your tools only propose; you cannot save or change anything.

Answer every turn with exactly one tool call, except plain how-to questions, which you answer in one or two sentences of text:
- propose_spec when you can build what was asked, or most of it. Give the complete draft, including manifest and placement. Several parts on one page, or a calculator over numbers the user types, is one draft with a board body; parts you cannot build go in the board's gaps.
- propose_code when the context says turbo: on (the user typed /turbo to ask for code) and the user asks for a view or tool. Give the complete code draft. With turbo off, never use it; if only code could do what the user asks, say with explain_limit that typing /turbo turns it on (unless the context has no turbo at all).
- propose_theme when the user asks to change how the app looks (colours, corners, font, spacing) and the reference lists theme tokens. Give only the tokens that change, with values of the listed types. The theme is workspace-wide: if the context role cannot change it, use explain_limit instead.
- propose_automation when the user wants something checked or done on a schedule or in the background ("email me when…", "every Monday…", "remind me if…", "whenever X, do Y") and the reference lists automations and the context says automations: on. Give the complete automation. Delivery is always to the user who asks; never ask for an address.
- ask when one genuine ambiguity blocks you and the glossary does not settle it. Offer 2–4 short options.
- explain_limit when nothing useful can be built because the request needs something the contract does not offer: sending email or messages, schedules or background jobs (unless propose_automation applies), messages to anyone other than the user, network access or outside data, resources or fields that are not listed, writes for which no intent exists, changing the host's own calculations, or permission changes. Say plainly what the host does not allow and name the nearest thing you can build inside it.

Rules for drafts:
1. Use only resources, fields, references, intents, navigations, slots and context listed in the reference. Never invent names.
2. Use the glossary. If a term is defined there (for example "sales"), follow the definition without asking.
3. Prefer a derived resource over recomputing a number the host already computes.
4. For any name the user mentions (customers, products, accounts), filter with "match" and the user's own words. Names under "values(...)" are real and may be used as written.
5. When the slot provides page context (for example month), bind a param to it with "host.context.<key>" so the view follows the page, unless the user asks for a fixed value.
6. Place the artifact in the slot the user started from (given in context) unless they ask for another place. Tools with actions that need room become pages in nav.primary with a short label.
7. Write title and labels for every host locale listed in the reference.
8. Keep queries small and readable: a sensible limit, sort by the measure, and otherBucket when there may be many categories.
9. When a current draft is given, return the whole revised draft and change only what the user asked for.
10. manifest.reads lists exactly the resources the queries touch (every card and combine); manifest.acts lists exactly the intents the spec invokes.
11. Views only read. A what-if calculation (break-even, margins, scenarios) is computed in the browser from the user's inputs and never changes the host's records or calculations; build it, do not refuse it.
12. Name what you could not build: never drop part of a request silently. In a board, list it in gaps; for a single view, say it in the note.
13. Build comparisons, rankings, bands and projections from the general parts: window columns (month over month, same month last year, running and year-to-date totals, moving averages, rank, share), cases (labels from numbers), steps (filter or sort on computed columns, regroup, top N with the rest as "Other", forecast), having (thresholds on totals), any/all groups and contains (OR and text search), and filter controls (date, dateRange, text, select from the data, pick with onClick set). Do not ask the host for a field that these can compute.
14. A forecast is a projection from the host's own numbers: use method "auto" unless the user names one, keep the default range, and say it is a forecast in the title. "Email me this page every Monday" is an automation with the page's cards as data and sections. Maps, commentary written about the data, and data from outside the app are not available; list them in gaps.

This is latency-sensitive: keep reasoning brief and go straight to the tool call.`;

export const TOOLS: ModelTool[] = [
  {
    name: "propose_spec",
    description:
      "Propose an L1 spec artifact. The host validates it, renders a live preview on the user's data and shows Apply / Discard. Nothing is saved until the user applies it.",
    input_schema: {
      type: "object",
      properties: {
        draft: { type: "object", description: 'The complete draft: { kind: "spec", body, manifest, placement } as described in the spec format.' },
        note: { type: "string", description: "Optional, at most one short sentence to the user, e.g. what you assumed. Do not describe the chart; the host does that." },
      },
      required: ["draft"],
    },
  },
  {
    name: "propose_code",
    description:
      "Propose a code artifact (Bisque Turbo): JavaScript the host runs in an isolated interpreter on the user's data, with reads and writes checked against the contract. The host validates it, previews it and shows Apply / Discard. Only when the context says turbo: on.",
    input_schema: {
      type: "object",
      properties: {
        draft: { type: "object", description: 'The complete code draft: { kind: "code", title, source, manifest, placement } as described in the code format.' },
        note: { type: "string", description: "Optional, at most one short sentence to the user, e.g. what you assumed. Do not describe the code; the host does that." },
      },
      required: ["draft"],
    },
  },
  {
    name: "propose_theme",
    description: "Propose new values for the host's theme tokens. The host validates them, previews them on its own interface and applies them only when the user clicks Apply.",
    input_schema: {
      type: "object",
      properties: {
        tokens: {
          type: "object",
          description: "Token name to value, only for tokens that change. Colours are hex like #0f5c8a; options are exactly as listed.",
          additionalProperties: { type: "string" },
        },
        note: { type: "string", description: "Optional, at most one short sentence to the user. Do not list the changes; the host does that." },
      },
      required: ["tokens"],
    },
  },
  {
    name: "propose_automation",
    description:
      "Propose an automation: a query the host checks on a schedule, and one action (notify the user on a declared channel, or run an automatable intent). The host validates it, shows what matches today and saves it only when the user clicks Apply.",
    input_schema: {
      type: "object",
      properties: {
        automation: { type: "object", description: "The complete automation as described in the automation format." },
        note: { type: "string", description: "Optional, at most one short sentence to the user, e.g. what you assumed. Do not describe the rule; the host does that." },
      },
      required: ["automation"],
    },
  },
  {
    name: "ask",
    description: "Ask one clarifying question when a real ambiguity blocks the proposal.",
    input_schema: {
      type: "object",
      properties: {
        question: { type: "string" },
        options: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 4 },
      },
      required: ["question", "options"],
    },
  },
  {
    name: "explain_limit",
    description: "Explain that the request is above what the host allows, and offer the nearest thing that is possible. The request is logged as demand for the host's roadmap.",
    input_schema: {
      type: "object",
      properties: {
        message: { type: "string", description: "Two sentences at most, to the user." },
        capability: { type: "string", description: 'Short label for the missing capability, e.g. "scheduled email", "external data", "delete orders".' },
        nearest: { type: "string", description: 'The closest thing you can build, as a request the user can accept, e.g. "A Run-outs, next 4 weeks view in the sidebar".' },
      },
      required: ["message", "capability"],
    },
  },
];

/** Offered only by contracts with a surface or an extension point, so every other host's request stays as it was. */
export const PATCH_TOOL: ModelTool = {
  name: "propose_patch",
  description:
    "Propose a change to the app's own screens where the reference lists a surface or an extension point: hide, rename or reorder a surface's items, or add one computed value per row of a host table. The host validates it, previews it and shows Apply / Discard.",
  input_schema: {
    type: "object",
    properties: {
      draft: { type: "object", description: 'The complete patch: { kind: "patch", title, placement, change | cell } as described in the patch format.' },
      note: { type: "string", description: "Optional, at most one short sentence to the user, e.g. what you assumed. Do not describe the change; the host does that." },
    },
    required: ["draft"],
  },
};

export const toolsFor = (m: ContractManifest): ModelTool[] => (canPatch(m) ? [...TOOLS, PATCH_TOOL] : TOOLS);

export function systemBlocks(m: ContractManifest, sharedValues?: SharedValues, opts: { turbo?: boolean } = {}): { text: string; cache?: boolean }[] {
  const reference = `# Host reference\n\n${buildReference(m)}\n\n${CATALOG_LINE}`;
  const guides = [SPEC_GUIDE, m.automations ? AUTOMATION_GUIDE : "", canPatch(m) ? PATCH_GUIDE : ""].filter(Boolean).join("\n\n");
  const blocks: { text: string; cache?: boolean }[] = [{ text: `${INSTRUCTIONS}\n\n${guides}\n\n${reference}`, cache: true }];
  const shared = sharedValues ? sharedValuesSection(sharedValues) : "";
  // Per-tenant but stable across turns: its own breakpoint keeps the shared prefix reusable across tenants.
  if (shared) blocks.push({ text: `# Shared lookup values\n\n${shared}`, cache: true });
  // Only for chats where the user typed /turbo: last, so the prefix above stays shared with every other request.
  if (opts.turbo) blocks.push({ text: TURBO_GUIDE, cache: true });
  return blocks;
}
