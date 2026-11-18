import { expiringDraft, sankeyDraft, sankeyRefinedDraft } from "./drafts";

/**
 * A rule-based stand-in for the model, so the demo and the tests can run
 * the whole authoring loop (conductor, validation, preview, Apply) without a
 * provider key. It reads only what the real model would read: the request's
 * text. It is not a model; anything it does not recognise gets a question.
 */
export type BrainTurn =
  | { tool: "propose_spec"; input: { draft: unknown; note?: string } }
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

/** One of the contract's metrics as a number, following the month tab when it is a sales number. */
function metricKpi(metric: "avg_price" | "open_campaigns", slot: string) {
  const sales = metric === "avg_price";
  return {
    kind: "spec",
    body: {
      component: "kpi",
      title: sales ? { en: "Average price per piece", ro: "Preț mediu pe bucată" } : { en: "Open campaigns", ro: "Campanii deschise" },
      data: {
        scan: sales ? "sales" : "campaigns",
        ...(sales ? { where: [["month", "=", { param: "month" }]] } : {}),
        measures: [{ metric, as: "value" }],
        limit: 1,
      },
      encode: { value: "value" },
      ...(sales ? { params: { month: { bind: "host.context.month" } } } : {}),
    },
    manifest: { reads: [sales ? "sales" : "campaigns"], acts: [] },
    placement: { slot },
  };
}

/** Pieces delivered per day, week or month over the last 120 days: a date bucket on a line. */
const piecesOverTime = (by: "day" | "week" | "month", slot: string) => ({
  kind: "spec",
  body: {
    component: "line",
    title: { en: `Pieces delivered per ${by}`, ro: `Bucăți livrate pe ${by === "day" ? "zi" : by === "week" ? "săptămână" : "lună"}` },
    data: {
      scan: "order_lines",
      // "period", not "month": a bucket may not shadow a field, and order lines have a month.
      bucket: [{ field: "delivery_date", by, as: "period" }],
      where: [["delivery_date", ">=", { today: -120 }]],
      groupBy: ["period"],
      measures: [{ sum: "qty_pieces", as: "pieces" }],
      orderBy: [["period", "asc"]],
      limit: 400,
    },
    encode: { x: "period", y: "pieces" },
  },
  manifest: { reads: ["order_lines"], acts: [] },
  placement: { slot },
});

/** Sales of each product to each key account in the month: a heatmap. */
const accountByProduct = (slot: string) => ({
  kind: "spec",
  body: {
    component: "heatmap",
    title: { en: "Sales by key account and product", ro: "Vânzări pe client cheie și produs" },
    data: {
      scan: "sales",
      join: [
        { on: "key_account_id", to: "key_accounts" },
        { on: "product_id", to: "products" },
      ],
      where: [["month", "=", { param: "month" }]],
      groupBy: ["key_accounts.name", "products.name"],
      measures: [{ sum: "value_ron", as: "value" }],
      orderBy: [["value", "desc"]],
      limit: 400,
    },
    encode: { x: "key_accounts.name", y: "products.name", value: "value" },
    params: { month: { bind: "host.context.month" } },
  },
  manifest: { reads: ["sales", "key_accounts", "products"], acts: [] },
  placement: { slot },
});

/** The month at a glance: three headline numbers. */
const monthStats = (slot: string) => ({
  kind: "spec",
  body: {
    component: "stats",
    title: { en: "The month at a glance", ro: "Luna pe scurt" },
    data: {
      scan: "sales",
      where: [["month", "=", { param: "month" }]],
      measures: [
        { sum: "value_ron", as: "value" },
        { sum: "qty_pieces", as: "pieces" },
        { countDistinct: "key_account_id", as: "accounts" },
      ],
      limit: 1,
    },
    encode: {
      items: [
        { value: "value", format: "money", label: { en: "Sales (RON)", ro: "Vânzări (RON)" } },
        { value: "pieces", label: { en: "Pieces", ro: "Bucăți" } },
        { value: "accounts", label: { en: "Key accounts", ro: "Clienți cheie" } },
      ],
    },
    params: { month: { bind: "host.context.month" } },
  },
  manifest: { reads: ["sales"], acts: [] },
  placement: { slot },
});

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

/**
 * The demo speaks Romanian too, and the stand-in's rules match English words:
 * common Romanian ones are added as their English keyword (the original words
 * stay, so names and numbers are untouched). A model needs none of this.
 */
const RO_KEYWORDS: [RegExp, string][] = [
  [/produs/, "product"],
  [/client|cont cheie/, "key account"],
  [/bucă|bucat/, "piece"],
  [/vânzăr|vanzar/, "sales"],
  [/expir/, "expiring lots"],
  [/campani/, "campaign"],
  [/reducere/, "discount"],
  [/pe săptămână|pe saptamana|săptămânal|saptamanal/, "per week"],
  [/pe lună|pe luna|lunar/, "per month"],
  [/pe zi|zilnic/, "per day"],
  [/rezumat|pe scurt/, "summary"],
  [/șterge|sterge/, "delete"],
  [/trimite-mi|e-mail|email/, "email me"],
  [/în fiecare luni|in fiecare luni/, "every monday"],
];
function toEnglishKeywords(prompt: string): string {
  const extra = RO_KEYWORDS.filter(([re]) => re.test(prompt)).map(([, en]) => en);
  return extra.length ? `${prompt} ${extra.join(" ")}` : prompt;
}

export function demoBrain(messages: Msg[]): BrainTurn {
  const last = messages[messages.length - 1];
  const result = last?.content.find((b) => b.type === "tool_result");
  if (result?.is_error) return { text: "I could not fix that automatically. Could you describe what you want differently?" };
  const text = last?.content.map((b) => b.text ?? "").join("\n") ?? "";
  const ctx = JSON.parse(/^Context: (.*)$/m.exec(text)?.[1] ?? "{}") as { slot?: string | null; automations?: "on" | "off" };
  const current = /Current draft \(revise this\):\n(.*)$/m.exec(text)?.[1];
  const prompt = toEnglishKeywords((/User: ([\s\S]*)$/.exec(text)?.[1] ?? "").toLowerCase());
  const slot = ctx.slot && ctx.slot !== "nav.primary" ? ctx.slot : "month.below-table";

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
  if (/delete|remove all|wipe/.test(prompt))
    return { tool: "explain_limit", input: { message: "Added features cannot delete orders. Use Imports → Undo in 4caster for that.", capability: "delete orders" } };

  if (current) {
    const draft = JSON.parse(current);
    if (/alder|brightway|piece|bucă/.test(prompt) && draft.body?.component === "sankey") {
      const next = clone(sankeyRefinedDraft);
      next.placement = draft.placement;
      return { tool: "propose_spec", input: { draft: next, note: "Switched to pieces and kept only Alder and Brightway." } };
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
  if (/\bpie\b|donut|share/.test(prompt)) {
    const d = salesBy(/product/.test(prompt) ? "products" : "key_accounts", /piece/.test(prompt) ? "qty_pieces" : "value_ron", slot);
    const { encode, otherBucket: _, ...rest } = d.body;
    return {
      tool: "propose_spec",
      input: { draft: { ...d, body: { ...rest, component: "pie", encode: { label: encode.x, value: "value", donut: /donut/.test(prompt) }, otherBucket: { maxSlices: 8 } } } },
    };
  }
  if (/heat ?map|every key account and product|account by product/.test(prompt)) return { tool: "propose_spec", input: { draft: accountByProduct(slot) } };
  if (/per (day|week|month)|weekly|daily|over time|trend/.test(prompt)) {
    const by = /per day|daily/.test(prompt) ? "day" : /per month/.test(prompt) ? "month" : "week";
    return { tool: "propose_spec", input: { draft: piecesOverTime(by, slot) } };
  }
  // Numbers the contract defines as metrics are measured by name, never rebuilt from fields.
  if (/average price|price per piece/.test(prompt)) return { tool: "propose_spec", input: { draft: metricKpi("avg_price", slot) } };
  if (/open campaigns|campaigns (are )?open/.test(prompt)) return { tool: "propose_spec", input: { draft: metricKpi("open_campaigns", slot) } };
  if (/summary|headline|at a glance|numbers for/.test(prompt)) return { tool: "propose_spec", input: { draft: monthStats(slot) } };
  if (/key account|customer|client/.test(prompt))
    return { tool: "propose_spec", input: { draft: salesBy("key_accounts", /piece/.test(prompt) ? "qty_pieces" : "value_ron", slot) } };
  if (/product/.test(prompt)) return { tool: "propose_spec", input: { draft: salesBy("products", /piece/.test(prompt) ? "qty_pieces" : "value_ron", slot) } };
  return {
    tool: "ask",
    input: {
      question: "What would you like to see? (This demo runs a scripted stand-in for the model.)",
      options: ["Sales flow as a Sankey", "Sales by key account as a pie", "Pieces delivered per week", "The month at a glance"],
    },
  };
}
