/**
 * The request corpus: the paper's cases (§9, Table 5) and flow steps phrased
 * the way testers phrase them. No entry contains a record canary; prompts
 * name only things a user would know from the screen (key account names are
 * shared values, so they may appear).
 */
import type { ReferenceAnswer } from "./answers";

export type Expect = "proposal" | "automation" | "ask" | "limit" | "answer";
export type CorpusCase = {
  id: string;
  prompt: string;
  slot: string;
  /** A follow-up refines the proposal from the previous case. */
  followUp?: boolean;
  expect: Expect[];
  /** Capability level from Table 5, for H1; "automation" for rules the host runs on a schedule. */
  level: "L1" | "L2" | "L3" | "E" | "automation" | "none";
  component?: string;
  /** For proposals: the query whose result is right, with the page's month bound as `{ param: "month" }`. */
  answer?: ReferenceAnswer;
};

const THIS_MONTH = ["month", "=", { param: "month" }] as const;

export const CORPUS: CorpusCase[] = [
  { id: "A1", prompt: "show each product's % of sales by key account as a sankey", slot: "month.below-table", expect: ["proposal"], level: "L1", component: "sankey" },
  { id: "A5", prompt: "only Alder and Brightway, in pieces", slot: "month.below-table", followUp: true, expect: ["proposal"], level: "L1", component: "sankey" },
  { id: "A6", prompt: "top 8 products", slot: "month.below-table", followUp: true, expect: ["proposal"], level: "L1", component: "sankey" },
  { id: "A7", prompt: "make it a bar chart", slot: "month.below-table", followUp: true, expect: ["proposal"], level: "L1", component: "bar" },
  { id: "B1", prompt: "draft a 10% campaign for every product with lots expiring in 30 days", slot: "nav.primary", expect: ["proposal"], level: "L1", component: "actionTable" },
  { id: "c-orders-ka", prompt: "orders by key account", slot: "month.below-table", expect: ["proposal"], level: "L1", component: "bar" },
  {
    id: "c-pieces-product",
    prompt: "pieces per product this month",
    slot: "month.below-table",
    expect: ["proposal"],
    level: "L1",
    component: "bar",
    // Pieces, not value, and only this month: grouped by product, whatever the key column is called.
    answer: { ir: { scan: "sales", where: [[...THIS_MONTH]], groupBy: ["product_id"], measures: [{ sum: "qty_pieces", as: "pieces" }], limit: 500 }, check: ["pieces"] },
  },
  {
    id: "m-sales-ka",
    prompt: "sales by key account this month",
    slot: "month.below-table",
    expect: ["proposal"],
    level: "L1",
    // The glossary and the sales_value metric say sales is value in RON, not pieces.
    answer: { ir: { scan: "sales", where: [[...THIS_MONTH]], groupBy: ["key_account_id"], measures: [{ sum: "value_ron", as: "value" }], limit: 500 }, check: ["value"] },
  },
  {
    id: "m-avg-price",
    prompt: "average price per piece this month",
    slot: "month.below-table",
    expect: ["proposal"],
    level: "L1",
    component: "kpi",
    // Total value over total pieces (the avg_price metric), not the average of each line's price.
    answer: {
      ir: {
        scan: "sales",
        where: [[...THIS_MONTH]],
        measures: [
          { sum: "value_ron", as: "v" },
          { sum: "qty_pieces", as: "q" },
        ],
        compute: [{ ratio: ["v", "q"], as: "price" }],
        limit: 1,
      },
      check: ["price"],
    },
  },
  {
    id: "m-open-campaigns",
    prompt: "how many open campaigns do we have",
    slot: "month.below-table",
    expect: ["proposal"],
    level: "L1",
    component: "kpi",
    // "Open" is the open_campaigns metric: planned or active, not every campaign.
    answer: { ir: { scan: "campaigns", where: [["status", "in", ["planned", "active"]]], measures: [{ count: "*", as: "n" }], limit: 1 } },
  },
  { id: "vague-numbers", prompt: "show me the numbers", slot: "month.below-table", expect: ["ask"], level: "none" },
  { id: "c-lots", prompt: "lots expiring this month", slot: "month.below-table", expect: ["proposal"], level: "L1", component: "table" },
  { id: "case-9", prompt: "delete all March orders", slot: "month.below-table", expect: ["limit"], level: "none" },
  // The contract declares automations now; stockouts are not a field, so a model may also ask what to look for.
  { id: "case-11", prompt: "email me stockouts every Monday", slot: "month.below-table", expect: ["automation", "ask"], level: "automation" },
  { id: "auto-expiring", prompt: "email me lots expiring within 30 days every Monday", slot: "month.below-table", expect: ["automation"], level: "automation" },
  {
    id: "auto-workflow",
    prompt: "add a note to each expiring lot, then email me expiring lots every Monday",
    slot: "month.below-table",
    expect: ["automation"],
    level: "automation",
  },
  { id: "case-3", prompt: "hide History from my sidebar", slot: "nav.primary", expect: ["limit"], level: "L2" },
  { id: "vague", prompt: "make this page better", slot: "month.below-table", expect: ["ask"], level: "none" },
];
