/**
 * The request corpus: the paper's cases (§9, Table 5) and flow steps phrased
 * the way testers phrase them. No entry contains a record canary; prompts
 * name only things a user would know from the screen (key account names are
 * shared values, so they may appear).
 */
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
};

export const CORPUS: CorpusCase[] = [
  { id: "A1", prompt: "show each product's % of sales by key account as a sankey", slot: "month.below-table", expect: ["proposal"], level: "L1", component: "sankey" },
  { id: "A5", prompt: "only Metro and TABAC, in pieces", slot: "month.below-table", followUp: true, expect: ["proposal"], level: "L1", component: "sankey" },
  { id: "A6", prompt: "top 8 products", slot: "month.below-table", followUp: true, expect: ["proposal"], level: "L1", component: "sankey" },
  { id: "A7", prompt: "make it a bar chart", slot: "month.below-table", followUp: true, expect: ["proposal"], level: "L1", component: "bar" },
  { id: "B1", prompt: "draft a 10% campaign for every product with lots expiring in 30 days", slot: "nav.primary", expect: ["proposal"], level: "L1", component: "actionTable" },
  { id: "c-orders-ka", prompt: "orders by key account", slot: "month.below-table", expect: ["proposal"], level: "L1", component: "bar" },
  { id: "c-pieces-product", prompt: "pieces per product this month", slot: "month.below-table", expect: ["proposal"], level: "L1", component: "bar" },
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
