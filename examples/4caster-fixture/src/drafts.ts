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

/** Flow A, step A5: "only Metro and TABAC, in pieces". */
export const sankeyRefinedDraft = {
  ...sankeyDraft,
  body: {
    ...sankeyDraft.body,
    title: { en: "Pieces flow: Metro and TABAC → product", ro: "Flux bucăți: Metro și TABAC → produs" },
    data: {
      ...sankeyDraft.body.data,
      where: [
        ["month", "=", { param: "month" }],
        ["key_accounts.name", "match", ["Metro", "TABAC"]],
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

const label = (en: string, ro: string) => ({ en, ro });

/**
 * "Break-even calculator": a board that reads nothing. The inputs stay in
 * the browser; the metrics and the chart are formulas over them, so trying
 * scenarios never touches a record.
 */
export const breakEvenDraft = {
  kind: "spec",
  body: {
    component: "board",
    title: label("Break-even calculator", "Calculator prag de rentabilitate"),
    params: {
      fixed_costs: { control: "number", label: label("Fixed costs (RON)", "Costuri fixe (RON)"), default: 20000, min: 0, step: 100, format: "money" },
      price: { control: "number", label: label("Selling price per unit", "Preț de vânzare pe unitate"), default: 50, min: 0, step: 0.5, format: "money" },
      variable_cost: { control: "number", label: label("Variable cost per unit", "Cost variabil pe unitate"), default: 30, min: 0, step: 0.5, format: "money" },
      expected_units: { control: "number", label: label("Expected units sold", "Unități estimate"), default: 1500, min: 0, step: 10 },
    },
    blocks: [
      {
        width: "full",
        spec: {
          component: "metrics",
          title: label("Results", "Rezultate"),
          items: [
            {
              id: "margin",
              label: label("Contribution margin / unit", "Marjă de contribuție / unitate"),
              value: { sub: [{ param: "price" }, { param: "variable_cost" }] },
              format: "money",
              highlight: [{ op: "<=", value: 0, tone: "bad" }],
            },
            {
              id: "margin_ratio",
              label: label("Contribution margin ratio", "Rată marjă de contribuție"),
              value: { pct: [{ col: "margin" }, { param: "price" }] },
              format: "percent",
            },
            {
              id: "be_units",
              label: label("Break-even units", "Unități la prag"),
              value: { ceil: { div: [{ param: "fixed_costs" }, { positive: { col: "margin" } }] } },
              format: "number",
            },
            { id: "be_revenue", label: label("Break-even revenue", "Venit la prag"), value: { mul: [{ col: "be_units" }, { param: "price" }] }, format: "money" },
            {
              id: "profit",
              label: label("Estimated profit", "Profit estimat"),
              value: { sub: [{ mul: [{ param: "expected_units" }, { col: "margin" }] }, { param: "fixed_costs" }] },
              format: "money",
              highlight: [
                { op: "<", value: 0, tone: "bad" },
                { op: ">=", value: 0, tone: "good" },
              ],
            },
            {
              id: "safety",
              label: label("Margin of safety", "Marjă de siguranță"),
              value: { pct: [{ sub: [{ param: "expected_units" }, { col: "be_units" }] }, { param: "expected_units" }] },
              format: "percent",
              highlight: [{ op: "<", value: 0, tone: "bad" }],
            },
          ],
        },
      },
      {
        width: "full",
        spec: {
          component: "series",
          title: label("Revenue vs total cost", "Venit vs cost total"),
          x: {
            label: label("Units sold", "Unități vândute"),
            from: 0,
            to: { max: [{ mul: [{ param: "expected_units" }, 1.5] }, { mul: [{ col: "be_units" }, 1.5] }, 10] },
            steps: 41,
            format: "number",
          },
          lines: [
            { id: "revenue", label: label("Revenue", "Venit"), value: { mul: [{ col: "x" }, { param: "price" }] } },
            { id: "total_cost", label: label("Total cost", "Cost total"), value: { add: [{ param: "fixed_costs" }, { mul: [{ col: "x" }, { param: "variable_cost" }] }] } },
          ],
          format: "money",
          mark: { at: { col: "be_units" }, label: label("Break-even", "Prag") },
        },
      },
    ],
  },
  manifest: { reads: [], acts: [] },
  placement: { slot: "nav.primary", label: label("Break-even", "Prag rentabilitate") },
} as const;

/**
 * "CFO early warning" on a host that has no finance data: the board builds
 * what 4caster can show (sales by month and by key account) and names every
 * part it cannot, with the host's reason, instead of leaving them out.
 */
export const earlyWarningDraft = {
  kind: "spec",
  body: {
    component: "board",
    title: label("CFO early warning", "Avertizare timpurie CFO"),
    blocks: [
      {
        width: "full",
        spec: {
          component: "bar",
          title: label("Sales by month", "Vânzări pe lună"),
          data: { scan: "sales", groupBy: ["month"], measures: [{ sum: "value_ron", as: "value" }], orderBy: [["month", "asc"]], limit: 24 },
          encode: { x: "month", y: "value" },
        },
      },
      {
        width: "half",
        spec: {
          component: "table",
          title: label("Sales by key account", "Vânzări pe client cheie"),
          data: {
            scan: "sales",
            join: [{ on: "key_account_id", to: "key_accounts" }],
            groupBy: ["key_accounts.name"],
            measures: [{ sum: "value_ron", as: "value" }],
            orderBy: [["value", "desc"]],
            limit: 20,
          },
          encode: { columns: [{ field: "key_accounts.name" }, { field: "value", format: "money" }] },
        },
      },
      {
        width: "half",
        spec: {
          component: "table",
          title: label("Lots expiring within 30 days", "Loturi care expiră în 30 de zile"),
          data: {
            scan: "stock_lots",
            join: [{ on: "product_id", to: "products" }],
            where: [["expiry_date", "<=", { today: 30 }]],
            select: ["products.name", "qty_pieces", "expiry_date"],
            orderBy: [["expiry_date", "asc"]],
            limit: 20,
          },
          encode: { columns: [{ field: "products.name" }, { field: "qty_pieces", format: "number" }, { field: "expiry_date", format: "date" }] },
          highlight: [{ field: "expiry_date", op: "<", value: { today: 7 }, tone: "bad" }],
        },
      },
    ],
    gaps: [
      { what: label("Overdue customer invoices", "Facturi clienți restante"), reason: "not_in_app" },
      { what: label("Upcoming supplier payments", "Plăți furnizori scadente"), reason: "not_in_app" },
      { what: label("Net income and net profit margin by month", "Profit net și marjă netă pe lună"), reason: "not_in_app" },
      { what: label("Current cash balances", "Solduri de numerar"), reason: "not_in_app" },
      { what: label("Outstanding receivables", "Creanțe de încasat"), reason: "not_in_app" },
    ],
  },
  manifest: { reads: ["sales", "key_accounts", "stock_lots", "products"], acts: [] },
  placement: { slot: "nav.primary", label: label("Early warning", "Avertizare") },
} as const;

/**
 * "Sales trends": month over month, a running total, a moving average, the
 * top products with the rest as Other, a click on a product filtering the
 * key-account card, and a straight-line forecast of pieces delivered. Built
 * only from general parts (window columns, steps, a pick param).
 */
export const salesTrendsDraft = {
  kind: "spec",
  body: {
    component: "board",
    title: label("Sales trends", "Tendințe vânzări"),
    params: { product: { control: "pick", label: label("Product", "Produs") } },
    blocks: [
      {
        width: "full",
        spec: {
          component: "table",
          title: label("Month over month", "Lună de lună"),
          data: { scan: "sales", groupBy: ["month"], measures: [{ sum: "value_ron", as: "value" }], orderBy: [["month", "asc"]], limit: 24 },
          derive: [
            { as: "prev", window: { fn: "prev", of: "value", order: "month" }, label: label("month before", "luna anterioară"), format: "money" },
            { as: "change", value: { pct: [{ sub: [{ col: "value" }, { col: "prev" }] }, { col: "prev" }] }, label: label("change", "variație"), format: "percent" },
            { as: "running", window: { fn: "running", of: "value", order: "month" }, label: label("running total", "total cumulat"), format: "money" },
            { as: "avg3", window: { fn: "moving", of: "value", order: "month", n: 3 }, label: label("3-month average", "medie 3 luni"), format: "money" },
          ],
          encode: { columns: [{ field: "month", format: "month" }, { field: "value", format: "money" }, { field: "change" }, { field: "running" }, { field: "avg3" }] },
          highlight: [{ when: [["change", "<", 0]], tone: "warn" }],
        },
      },
      {
        width: "half",
        spec: {
          component: "pie",
          title: label("Top products", "Produse de top"),
          data: {
            scan: "sales",
            join: [{ on: "product_id", to: "products" }],
            groupBy: ["products.name"],
            measures: [{ sum: "value_ron", as: "value" }],
            orderBy: [["value", "desc"]],
            limit: 200,
          },
          steps: [{ top: { n: 5, rest: { into: "products.name", label: label("Other products", "Alte produse") } } }],
          encode: { label: "products.name", value: "value", donut: true, format: "money" },
          onClick: { set: "product", value: { field: "products.name" } },
        },
      },
      {
        width: "half",
        spec: {
          component: "bar",
          title: label("By key account", "Pe client cheie"),
          data: {
            scan: "sales",
            join: [
              { on: "key_account_id", to: "key_accounts" },
              { on: "product_id", to: "products" },
            ],
            where: [["products.name", "=", { param: "product", optional: true }]],
            groupBy: ["key_accounts.name"],
            measures: [{ sum: "value_ron", as: "value" }],
            orderBy: [["value", "desc"]],
            limit: 20,
          },
          derive: [{ as: "share", window: { fn: "share", of: "value" }, label: label("share", "pondere"), format: "percent" }],
          encode: { x: "key_accounts.name", y: "value", format: "money" },
        },
      },
      {
        width: "full",
        spec: {
          component: "line",
          title: label("Pieces delivered, with a 3-month projection", "Bucăți livrate, cu proiecție pe 3 luni"),
          data: {
            scan: "order_lines",
            groupBy: ["delivery_date"],
            bucket: { delivery_date: "month" },
            measures: [{ sum: "qty_pieces", as: "pieces" }],
            orderBy: [["delivery_date", "asc"]],
            limit: 24,
          },
          steps: [{ forecast: { along: "delivery_date", periods: 3, cols: ["pieces"], flag: "projected" } }],
          encode: { x: "delivery_date", y: "pieces", format: "number" },
        },
      },
    ],
  },
  manifest: { reads: ["sales", "products", "key_accounts", "order_lines"], acts: [] },
  placement: { slot: "nav.primary", label: label("Trends", "Tendințe") },
} as const;
