import { toManifest } from "@bisquejs/contract";
import { reportFromBoard } from "@bisquejs/spec";
import { contract } from "./contract";
import { breakEvenDraft, earlyWarningDraft, expiringDraft, salesTrendsDraft, sankeyDraft, sankeyRefinedDraft } from "./drafts";
import { leaderboardDraft, monthAddonDraft } from "./turbo";

/**
 * A rule-based stand-in for the model, so the demo and the tests can run
 * the whole authoring loop (conductor, validation, preview, Apply) without a
 * provider key. It reads only what the real model would read: the request's
 * text. It is not a model; anything it does not recognise gets a question.
 */
export type BrainTurn =
  | { tool: "propose_spec"; input: { draft: unknown; note?: string } }
  | { tool: "propose_code"; input: { draft: unknown; note?: string } }
  | { tool: "propose_automation"; input: { automation: unknown; note?: string } }
  | { tool: "ask"; input: { question: string; options: string[] } }
  | { tool: "explain_limit"; input: { message: string; capability: string; nearest?: string } }
  | { text: string };

type Msg = { role: string; content: { type: string; text?: string; content?: string; is_error?: boolean }[] };

// biome-ignore lint/suspicious/noExplicitAny: the stand-in edits draft shapes freely; the validator checks what comes out.
const clone = <T>(x: T): any => JSON.parse(JSON.stringify(x));

function salesBy(dim: "key_accounts" | "products", measure: "value_ron" | "qty_pieces", slot: string) {
  const label = dim === "key_accounts" ? "key account" : "product";
  return {
    kind: "spec",
    body: {
      component: "bar",
      title:
        measure === "value_ron"
          ? { en: `Sales by ${label}`, ro: dim === "key_accounts" ? "Vânzări pe client cheie" : "Vânzări pe produs" }
          : { en: `Pieces by ${label}`, ro: dim === "key_accounts" ? "Bucăți pe client cheie" : "Bucăți pe produs" },
      data: {
        scan: "sales",
        join: [{ on: dim === "key_accounts" ? "key_account_id" : "product_id", to: dim }],
        where: [["month", "=", { param: "month" }]],
        groupBy: [`${dim}.name`],
        measures: [{ sum: measure, as: "value" }],
        orderBy: [["value", "desc"]],
        limit: 50,
      },
      encode: { x: `${dim}.name`, y: "value" },
      params: { month: { bind: "host.context.month" } },
      ...(dim === "products" ? { otherBucket: { maxCategories: 12 } } : {}),
    },
    manifest: { reads: ["sales", dim], acts: [] },
    placement: { slot },
  };
}

const lotsThisMonth = (slot: string) => ({
  kind: "spec",
  body: {
    component: "table",
    title: { en: "Lots expiring within 30 days", ro: "Loturi care expiră în 30 de zile" },
    data: {
      scan: "stock_lots",
      join: [{ on: "product_id", to: "products" }],
      where: [["expiry_date", "<=", { today: 30 }]],
      select: ["products.name", "qty_pieces", "expiry_date"],
      orderBy: [["expiry_date", "asc"]],
      limit: 50,
    },
    encode: { columns: [{ field: "products.name" }, { field: "qty_pieces", format: "number" }, { field: "expiry_date", format: "date" }] },
  },
  manifest: { reads: ["stock_lots", "products"], acts: [] },
  placement: { slot },
});

/** "Every Monday, send me lots expiring within 30 days", optionally noting each lot on its product first. */
const expiringAlert = (withNote: boolean) => ({
  kind: "automation",
  title: { en: withNote ? "Note and report lots expiring within 30 days" : "Lots expiring within 30 days", ro: "Loturi care expiră în 30 de zile" },
  schedule: { every: "week", on: "mon" },
  data: {
    scan: "stock_lots",
    join: [{ on: "product_id", to: "products" }],
    where: [["expiry_date", "<=", { today: 30 }]],
    select: ["id", "product_id", "products.name", "qty_pieces", "expiry_date"],
    orderBy: [["expiry_date", "asc"]],
    limit: 200,
  },
  when: "rows",
  repeat: "new",
  key: "id",
  columns: [{ field: "products.name" }, { field: "qty_pieces", format: "number" }, { field: "expiry_date", format: "date" }],
  then: withNote
    ? [
        { intent: "note.add", args: { productId: { field: "product_id" }, body: { template: "Lot expiring {expiry_date}: {qty_pieces} pieces" }, kind: { literal: "general" } } },
        { notify: "inbox" },
      ]
    : { notify: "inbox" },
  manifest: { reads: ["stock_lots", "products"], acts: withNote ? ["note.add"] : [], channels: ["inbox"] },
});

export function demoBrain(messages: Msg[]): BrainTurn {
  const last = messages[messages.length - 1];
  const result = last?.content.find((b) => b.type === "tool_result");
  if (result?.is_error) return { text: "I could not fix that automatically. Could you describe what you want differently?" };
  const text = last?.content.map((b) => b.text ?? "").join("\n") ?? "";
  const ctx = JSON.parse(/^Context: (.*)$/m.exec(text)?.[1] ?? "{}") as { slot?: string | null; automations?: "on" | "off"; code?: "on" | "off" };
  const current = /Current draft \(revise this\):\n(.*)$/m.exec(text)?.[1];
  const prompt = (/User: ([\s\S]*)$/.exec(text)?.[1] ?? "").toLowerCase();
  const slot = ctx.slot && ctx.slot !== "nav.primary" ? ctx.slot : "month.below-table";

  // Code: when the context says code: on (the app's tiers, and /turbo where code is behind it), view and tool requests are answered with code.
  const currentCode = /Current code draft \(revise this[^)]*\):\n(.*)$/m.exec(text)?.[1];
  // An add-on: changes to the host's own month table and page, remembered settings, shortcuts.
  if (ctx.code === "on" && /column|per piece|colou?r (the )?rows|highlight rows|shortcut|command|rearrange|layout|added views first|remember|add-on/.test(prompt))
    return {
      tool: "propose_code",
      input: {
        draft: monthAddonDraft(),
        note: "An add-on for the month table: a RON-per-piece column, rows coloured against a warning line it remembers for you, and commands (⌘K) to move the line or put your added views first.",
      },
    };
  if (ctx.code === "on" && !/e-?mail|every (monday|week|day)|schedule|remind me|delete|remove all|wipe|colou?r|theme/.test(prompt)) {
    const draft = leaderboardDraft(ctx.slot === "nav.primary" ? "nav.primary" : slot === "product.detail" ? slot : "month.below-table");
    if (currentCode) draft.placement = JSON.parse(currentCode).placement;
    // A revision the stand-in understands: start on pieces instead of RON.
    if (/piece|bucă/.test(prompt)) draft.source = draft.source.replace('by: "value"', 'by: "pieces"');
    return {
      tool: "propose_code",
      input: { draft, note: currentCode ? "Revised the code." : "Written as code with Turbo: search, switch RON and pieces, click a bar for details and notes." },
    };
  }

  const scheduled = /e-?mail|every (monday|week|day)|schedule|remind me/.test(prompt);
  // Like the model, only offer automations when the request says this host takes them.
  if (scheduled && ctx.automations !== "on")
    return {
      tool: "explain_limit",
      input: {
        message: "Here, added features can't send email or run on a schedule; they work while you have them open.",
        capability: "scheduled email",
        nearest: "Lots expiring within 30 days, as a table below the month table",
      },
    };
  if (scheduled && /page|dashboard|early warning|trends|report/.test(prompt)) {
    const page = /trend/.test(prompt) ? salesTrendsDraft : earlyWarningDraft;
    const { automation, skipped } = reportFromBoard(clone(page), toManifest(contract), { role: "member", schedule: { every: "week", on: "mon" }, channel: "inbox" });
    const left = skipped.map((x) => x.title).join(", ");
    return {
      tool: "propose_automation",
      input: { automation, note: `The demo delivers to its inbox, on the Automations page, instead of email.${left ? ` Not in the message: ${left}.` : ""}` },
    };
  }
  if (scheduled && /expir|lots/.test(prompt))
    return {
      tool: "propose_automation",
      input: { automation: expiringAlert(/note/.test(prompt)), note: "The demo delivers to its inbox, on the Automations page, instead of email." },
    };
  if (scheduled)
    return {
      tool: "ask",
      input: { question: "What should the automation look for? (This demo runs a scripted stand-in for the model.)", options: ["Email me expiring lots every Monday"] },
    };
  if (/hide|rename|reorder|colou?r|theme|sidebar order/.test(prompt))
    return {
      tool: "explain_limit",
      input: { message: "Changing the sidebar, labels or colours is not available yet in this version.", capability: "personalization (navigation and labels)" },
    };
  // Boards: a calculator over typed numbers, and a multi-card page that names what the app cannot show.
  if (/break.?even|contribution margin/.test(prompt))
    return { tool: "propose_spec", input: { draft: clone(breakEvenDraft), note: "Everything is computed from the numbers you type; nothing is read or saved from your records." } };
  if (/early warning|cfo|financial health/.test(prompt))
    return {
      tool: "propose_spec",
      input: { draft: clone(earlyWarningDraft), note: "4caster shares no invoices, supplier payments, costs or cash with Bisque, so those parts are listed as not included." },
    };
  if (/trend|month over month|year to date|running total|moving average|forecast|top products/.test(prompt))
    return {
      tool: "propose_spec",
      input: { draft: clone(salesTrendsDraft), note: "The projection extends the straight-line trend of past months; it is not a prediction from outside data." },
    };
  if (/delete|remove all|wipe/.test(prompt))
    return { tool: "explain_limit", input: { message: "Added features cannot delete orders. Use Imports → Undo in 4caster for that.", capability: "delete orders" } };

  if (current) {
    const draft = JSON.parse(current);
    if (/metro|tabac|piece|bucă/.test(prompt) && draft.body?.component === "sankey") {
      const next = clone(sankeyRefinedDraft);
      next.placement = draft.placement;
      return { tool: "propose_spec", input: { draft: next, note: "Switched to pieces and kept only Metro and TABAC." } };
    }
    const m = /top (\d+)/.exec(prompt);
    if (m && draft.body?.component === "sankey") {
      draft.body.otherBucket = { maxTargets: Number(m[1]) };
      return { tool: "propose_spec", input: { draft } };
    }
    if (/bar/.test(prompt) && draft.body?.component === "sankey") {
      const b = draft.body;
      draft.body = { component: "bar", title: b.title, data: b.data, params: b.params, encode: { x: b.encode.source, y: b.encode.value, series: b.encode.target, stacked: true } };
      return { tool: "propose_spec", input: { draft } };
    }
  }
  if (/sankey|flow/.test(prompt)) {
    const d = clone(sankeyDraft);
    d.placement = { slot };
    return { tool: "propose_spec", input: { draft: d, note: "“Sales” is the RON value from the glossary." } };
  }
  if (/expir/.test(prompt) && /draft|campaign|discount/.test(prompt)) return { tool: "propose_spec", input: { draft: clone(expiringDraft) } };
  if (/expir|lots/.test(prompt)) return { tool: "propose_spec", input: { draft: lotsThisMonth(slot) } };
  if (/key account|customer|client/.test(prompt))
    return { tool: "propose_spec", input: { draft: salesBy("key_accounts", /piece/.test(prompt) ? "qty_pieces" : "value_ron", slot) } };
  if (/product/.test(prompt)) return { tool: "propose_spec", input: { draft: salesBy("products", /piece/.test(prompt) ? "qty_pieces" : "value_ron", slot) } };
  return {
    tool: "ask",
    input: {
      question: "What would you like to see? (This demo runs a scripted stand-in for the model.)",
      options: ["Sales flow as a Sankey", "Orders by key account", "Lots expiring this month"],
    },
  };
}
