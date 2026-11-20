/**
 * Reference drafts for the paper's flows, used by tests, the scripted model
 * and the demo. These are what a good conductor turn should produce.
 */

/** Listing 3: the Sankey (Flow A, step A4). */
export const sankeyDraft = {
  kind: "spec",
  body: {
    component: "sankey",
    title: { en: "Sales flow: key account → product", ro: "Flux vânzări: client cheie → produs" },
    data: {
      scan: "sales",
      join: [
        { on: "key_account_id", to: "key_accounts" },
        { on: "product_id", to: "products" },
      ],
      where: [["month", "=", { param: "month" }]],
      // products.id rides along so a click can open the product (navigation needs the id, not the name).
      groupBy: ["key_accounts.name", "products.name", "products.id"],
      measures: [{ sum: "value_ron", as: "value" }],
      orderBy: [["value", "desc"]],
      limit: 400,
    },
    encode: { source: "key_accounts.name", target: "products.name", value: "value", label: "share-of-source" },
    params: { month: { bind: "host.context.month" } },
    otherBucket: { maxTargets: 12 },
    onClick: { navigate: "open.product", args: { productId: { field: "products.id" } } },
  },
  manifest: { reads: ["sales", "key_accounts", "products"], acts: [] },
  placement: { slot: "month.below-table" },
} as const;

/** Flow A, step A5: "only Alder and Brightway, in pieces". */
export const sankeyRefinedDraft = {
  ...sankeyDraft,
  body: {
    ...sankeyDraft.body,
    title: { en: "Pieces flow: Alder and Brightway → product", ro: "Flux bucăți: Alder și Brightway → produs" },
    data: {
      ...sankeyDraft.body.data,
      where: [
        ["month", "=", { param: "month" }],
        ["key_accounts.name", "match", ["Alder", "Brightway"]],
      ],
      measures: [{ sum: "qty_pieces", as: "value" }],
    },
  },
} as const;

/** Flow B: expiring lots → discount campaign drafts, as a nav page. */
export const expiringDraft = {
  kind: "spec",
  body: {
    component: "actionTable",
    title: { en: "Expiring lots → campaign drafts", ro: "Loturi care expiră → ciorne de campanie" },
    data: {
      scan: "stock_lots",
      join: [{ on: "product_id", to: "products" }],
      where: [["expiry_date", "<=", { today: 30 }]],
      groupBy: ["products.id", "products.name"],
      measures: [
        { sum: "qty_pieces", as: "pieces" },
        { min: "expiry_date", as: "earliest" },
      ],
      orderBy: [["earliest", "asc"]],
      limit: 100,
    },
    encode: {
      rowKey: "products.id",
      columns: [
        { field: "products.name", label: { en: "Product", ro: "Produs" } },
        { field: "pieces", label: { en: "Pieces expiring", ro: "Bucăți care expiră" }, format: "number" },
        { field: "earliest", label: { en: "Earliest expiry", ro: "Prima expirare" }, format: "date" },
      ],
      inputs: [{ name: "discount", label: { en: "Discount %", ro: "Reducere %" }, type: "number", default: 10, min: 0, max: 90 }],
      action: {
        intent: "campaign.draft",
        label: { en: "Create drafts", ro: "Creează ciorne" },
        args: {
          name: { template: "Clearance {products.name}" },
          type: { literal: "discount" },
          productIds: { list: [{ field: "products.id" }] },
          keyAccountIds: { literal: [] },
          dateFrom: { today: 0 },
          dateTo: { today: 30 },
          discountPct: { input: "discount" },
        },
      },
    },
  },
  manifest: { reads: ["stock_lots", "products"], acts: ["campaign.draft"] },
  placement: { slot: "nav.primary", label: { en: "Expiring → drafts", ro: "Expiră → ciorne" } },
} as const;
