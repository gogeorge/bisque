import { defineBisque, derived, ref, z } from "@bisque/contract";

/**
 * Listing 1 of the paper, adapted to the shapes in 4caster's
 * `src/lib/types.ts`. This lives here, not in 4caster: the real integration
 * belongs on a branch of the 4caster repository (Appendix C.4).
 *
 * Differences from the listing, all deliberate:
 * - `month` is `YYYY-MM-01` everywhere (4caster stores months that way, and
 *   the `month` page context uses the same form, so `month = {param}` matches).
 * - Fields carry `label` metadata for the deterministic describer (Fig. 8b).
 * - `price.set` is marked `money`, so the review sheet insists on `confirm`.
 */
export const contract = defineBisque({
  app: "4caster",
  version: "1.4.0",
  locales: ["en", "ro"],
  defaultLocale: "en",
  glossary: {
    sales: "Monetary value of delivered orders in RON excl. VAT (sales.value_ron), unless the user says pieces (qty_pieces).",
    "key account": "A retail customer such as Alder Foods or Brightway Markets (resource key_accounts).",
  },
  resources: {
    products: {
      label: "products",
      fields: {
        id: z.string(),
        name: z.string().meta({ label: "product" }),
        brand: z.string().nullable(),
        pieces_per_box: z.number().meta({ label: "pieces per box" }),
        lead_time_days: z.number().meta({ label: "lead time", unit: "days" }),
        active: z.boolean(),
      },
    },
    key_accounts: {
      label: "key accounts",
      fields: { id: z.string(), code: z.string(), name: z.string().meta({ label: "key account" }) },
      values: { name: "share" },
    },
    order_lines: {
      label: "order lines",
      describe: "One delivered order line. Counts in the month it is delivered.",
      fields: {
        id: z.string(),
        product_id: ref("products"),
        key_account_id: ref("key_accounts"),
        delivery_date: z.string().date(),
        month: z.string().describe("YYYY-MM-01, first day of the delivery month"),
        qty_pieces: z.number().meta({ label: "pieces", unit: "pieces, not boxes" }),
      },
      cap: 20_000,
    },
    sales: derived({
      label: "sales",
      describe: "order_lines valued at the price in force on the delivery date",
      fields: {
        id: z.string(),
        product_id: ref("products"),
        key_account_id: ref("key_accounts"),
        month: z.string().describe("YYYY-MM-01"),
        qty_pieces: z.number().meta({ label: "pieces", unit: "pieces" }),
        value_ron: z.number().meta({ label: "sales value (RON)", unit: "RON excl. VAT" }),
      },
      cap: 20_000,
    }),
    stock_lots: {
      label: "stock lots",
      fields: {
        id: z.string(),
        product_id: ref("products"),
        qty_pieces: z.number().meta({ label: "pieces" }),
        expiry_date: z.string().date().meta({ label: "expiry date" }),
      },
    },
    campaigns: {
      label: "campaigns",
      fields: {
        id: z.string(),
        name: z.string(),
        type: z.enum(["discount", "bundle", "marketing", "other"]),
        date_from: z.string().date(),
        date_to: z.string().date(),
        status: z.enum(["planned", "active", "done", "cancelled"]),
      },
    },
  },
  intents: {
    "note.add": {
      describe: "Add a note to a product",
      label: "Add note",
      args: z.object({ productId: z.string(), body: z.string().max(500), kind: z.enum(["general", "supplier_delay"]) }),
      policy: "toast-undo",
      batch: 20,
      automate: true,
    },
    "campaign.draft": {
      describe: "Create a campaign in status planned. Empty keyAccountIds means all key accounts.",
      label: { en: "Create campaign draft", ro: "Creează ciornă de campanie" },
      args: z.object({
        name: z.string().max(80),
        type: z.enum(["discount", "bundle", "marketing", "other"]),
        productIds: z.array(z.string()).max(50),
        keyAccountIds: z.array(z.string()).max(20),
        dateFrom: z.string().date(),
        dateTo: z.string().date(),
        discountPct: z.number().min(0).max(90).optional(),
      }),
      policy: "confirm",
      rate: { perMinute: 5 },
      batch: 20,
      fields: {
        name: { label: "campaign" },
        productIds: { label: "products", format: "list" },
        keyAccountIds: { label: "key accounts", format: "list" },
        dateFrom: { label: "from", format: "date" },
        dateTo: { label: "to", format: "date" },
        discountPct: { label: "discount", format: "percent" },
      },
    },
    "price.set": {
      describe: "Set a sell price from a date. keyAccountId null sets the list price.",
      label: "Set price",
      args: z.object({ productId: z.string(), keyAccountId: z.string().nullable(), validFrom: z.string().date(), price: z.number().positive() }),
      policy: "confirm",
      money: true,
      fields: { price: { format: "money" }, validFrom: { label: "valid from", format: "date" } },
    },
  },
  // The numbers people ask for by name, defined once, so every view of "sales" agrees.
  metrics: {
    sales_value: {
      label: "sales value",
      resource: "sales",
      agg: "sum",
      field: "value_ron",
      format: "money",
      unit: "RON",
      describe: "delivered orders at the price in force, RON excl. VAT",
    },
    pieces_sold: { label: "pieces sold", resource: "sales", agg: "sum", field: "qty_pieces", format: "number", unit: "pieces" },
    avg_price: { label: "average price per piece", ratio: ["sales_value", "pieces_sold"], format: "money", unit: "RON" },
    open_campaigns: { label: "open campaigns", resource: "campaigns", agg: "count", field: "*", where: [["status", "in", ["planned", "active"]]] },
  },
  automations: {
    cadence: "day",
    timeZone: "Europe/Bucharest",
    maxPerUser: 10,
    channels: { inbox: { label: "the demo inbox", describe: "the demo's in-app inbox, standing in for email" } },
  },
  navigation: {
    "open.product": { describe: "Open the product's detail panel", args: z.object({ productId: z.string() }) },
    "open.month": { describe: "Switch the month tab", args: z.object({ month: z.string() }) },
  },
  context: {
    month: { type: z.string().describe("YYYY-MM-01 of the tab being viewed"), pages: ["/", "/forecast"], label: "the month tab" },
    productId: { type: z.string(), pages: ["/"], when: "a product row is open", label: "the open product" },
  },
  slots: {
    "nav.primary": { accepts: ["page"], label: "in the sidebar" },
    "month.below-table": {
      accepts: ["spec", "code"],
      size: "wide",
      context: ["month"],
      label: "below the month table",
      starters: ["Orders by key account", "Lots expiring this month", "Pieces per product this month"],
    },
    "product.detail": { accepts: ["spec", "code"], size: "narrow", context: ["month", "productId"], label: "in the product panel" },
    "forecast.extra": { accepts: ["spec"], size: "wide", context: ["month"], label: "on the forecast page" },
    "campaigns.side": { accepts: ["spec"], size: "narrow", label: "beside the campaign list" },
  },
  components: {
    "4caster.money": { describe: "4caster's money formatter", props: z.object({ value: z.number(), unit: z.enum(["ron", "pcs", "box"]) }) },
  },
  extensionPoints: {
    "table.month.columns": { row: "MonthRow", returns: "number | string" },
    "table.month.rowRules": { row: "MonthRow", returns: "tone: ok | warn | bad" },
  },
  theme: { accent: "color", surface: "color", ink: "color", radius: "length", font: ["sans", "mono"] },
});
