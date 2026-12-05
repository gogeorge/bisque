import { defineBisque, ref, z } from "@crasi/bisque-contract";

/**
 * A made-up wholesale app for the homepage demo. The contract and the query
 * engine are real, and the page runs these drafts through the host's real
 * validator and renderers. The drafts themselves are written by hand, so the
 * page needs neither a model nor a server.
 */
export const sampleContract = defineBisque({
  app: "fernhill",
  version: "1.0.0",
  locales: ["en"],
  defaultLocale: "en",
  glossary: { revenue: "Invoiced value of an order line in USD, excluding tax." },
  resources: {
    accounts: { label: "accounts", fields: { id: z.string(), name: z.string().meta({ label: "account" }) }, values: { name: "share" } },
    products: { label: "products", fields: { id: z.string(), name: z.string().meta({ label: "product" }) } },
    orders: {
      label: "orders",
      describe: "One delivered order line.",
      fields: {
        id: z.string(),
        account_id: ref("accounts"),
        product_id: ref("products"),
        month: z.string().describe("YYYY-MM-01"),
        units: z.number().meta({ label: "units", unit: "units" }),
        revenue: z.number().meta({ label: "revenue", unit: "USD" }),
      },
      cap: 5000,
    },
  },
  context: { month: { type: z.string().describe("YYYY-MM-01 of the month in view"), pages: ["/"], label: "the month in view" } },
  slots: { "home.main": { accepts: ["spec"], size: "wide", context: ["month"], label: "on the home page" } },
  theme: { accent: "color", surface: "color", ink: "color", radius: "length", font: ["sans", "mono"] },
});

const ACCOUNTS = ["Alder Grocers", "Birchway Markets", "Cedar & Sons", "Dunmore Deli"];
const PRODUCTS = ["Rye loaf", "Oat crackers", "Fig jam", "Sea salt", "Plum chutney", "Walnut butter"];
const MONTHS = ["2026-09-01", "2026-10-01"];
const PRICES = [6, 4.5, 8, 3, 7.5, 11];

export const SAMPLE_MONTH = "2026-10-01";

/** The whole working set, as a host would hold it in the browser. Fixed numbers, so the page reads the same every time. */
export function sampleStore() {
  const orders = [];
  for (const [m, month] of MONTHS.entries()) {
    for (const [a] of ACCOUNTS.entries()) {
      for (const [p] of PRODUCTS.entries()) {
        const units = 20 + (((a + 2) * (p + 3) * (m + 5) * 7) % 180);
        orders.push({ id: `o${m}${a}${p}`, account_id: `a${a}`, product_id: `p${p}`, month, units, revenue: units * PRICES[p] });
      }
    }
  }
  return {
    accounts: ACCOUNTS.map((name, i) => ({ id: `a${i}`, name })),
    products: PRODUCTS.map((name, i) => ({ id: `p${i}`, name })),
    orders,
  };
}

const monthFilter = [["month", "=", { param: "month" }]];
const monthParam = { month: { bind: "host.context.month" } };
const join = {
  account: { on: "account_id", to: "accounts" },
  product: { on: "product_id", to: "products" },
};

export const SAMPLE_PROMPTS = [
  {
    id: "bar",
    prompt: "Revenue by account this month",
    draft: {
      kind: "spec",
      body: {
        component: "bar",
        title: { en: "Revenue by account" },
        data: {
          scan: "orders",
          join: [join.account],
          where: monthFilter,
          groupBy: ["accounts.name"],
          measures: [{ sum: "revenue", as: "revenue" }],
          orderBy: [["revenue", "desc"]],
          limit: 20,
        },
        encode: { x: "accounts.name", y: "revenue" },
        params: monthParam,
      },
      manifest: { reads: ["orders", "accounts"], acts: [] },
      placement: { slot: "home.main" },
    },
  },
  {
    id: "sankey",
    prompt: "Which products does each account buy?",
    draft: {
      kind: "spec",
      body: {
        component: "sankey",
        title: { en: "Accounts → products" },
        data: {
          scan: "orders",
          join: [join.account, join.product],
          where: monthFilter,
          groupBy: ["accounts.name", "products.name"],
          measures: [{ sum: "revenue", as: "revenue" }],
          orderBy: [["revenue", "desc"]],
          limit: 100,
        },
        encode: { source: "accounts.name", target: "products.name", value: "revenue", label: "share-of-source" },
        params: monthParam,
      },
      manifest: { reads: ["orders", "accounts", "products"], acts: [] },
      placement: { slot: "home.main" },
    },
  },
  {
    id: "table",
    prompt: "Top three products by units",
    draft: {
      kind: "spec",
      body: {
        component: "table",
        title: { en: "Top products by units" },
        data: {
          scan: "orders",
          join: [join.product],
          where: monthFilter,
          groupBy: ["products.name"],
          measures: [
            { sum: "units", as: "units" },
            { sum: "revenue", as: "revenue" },
          ],
          orderBy: [["units", "desc"]],
          limit: 3,
        },
        encode: {
          columns: [
            { field: "products.name", label: { en: "Product" } },
            { field: "units", label: { en: "Units" }, format: "number" },
            { field: "revenue", label: { en: "Revenue" }, format: "money" },
          ],
        },
        params: monthParam,
      },
      manifest: { reads: ["orders", "products"], acts: [] },
      placement: { slot: "home.main" },
    },
  },
] as const;
