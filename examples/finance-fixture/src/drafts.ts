/**
 * The CFO early-warning page as a good conductor turn would propose it for
 * this contract: KPI cards, tables and charts on one board, with overdue
 * items and negative results highlighted, and everything read-only.
 */
const t = (en: string) => ({ en });

/** Invoiced revenue by month merged with supplier bills by month, then net income and margin. */
const monthly = {
  data: {
    scan: "invoices",
    where: [["status", "!=", "void"]],
    groupBy: ["issued_on"],
    bucket: { issued_on: "month" },
    measures: [{ sum: "amount", as: "revenue" }],
    orderBy: [["issued_on", "asc"]],
    limit: 24,
  },
  combine: [{ data: { scan: "bills", groupBy: ["issued_on"], bucket: { issued_on: "month" }, measures: [{ sum: "amount", as: "expenses" }], limit: 24 }, on: ["issued_on"] }],
  derive: [
    { as: "net_income", value: { sub: [{ col: "revenue" }, { col: "expenses" }] }, label: t("net income"), format: "money" },
    { as: "net_margin", value: { pct: [{ col: "net_income" }, { col: "revenue" }] }, label: t("net profit margin"), format: "percent" },
  ],
} as const;

const unpaid = [["status", "=", "sent"]] as const;

export const cfoDraft = {
  kind: "spec",
  body: {
    component: "board",
    title: t("CFO early warning"),
    blocks: [
      {
        width: "third",
        spec: {
          component: "kpi",
          title: t("Cash balance"),
          data: { scan: "bank_accounts", measures: [{ sum: "balance", as: "cash" }], limit: 1 },
          encode: { value: "cash", format: "money" },
          highlight: [{ field: "cash", op: "<", value: 0, tone: "bad" }],
        },
      },
      {
        width: "third",
        spec: {
          component: "kpi",
          title: t("Outstanding receivables"),
          data: {
            scan: "invoices",
            where: unpaid,
            measures: [
              { sum: "amount", as: "billed" },
              { sum: "paid_amount", as: "paid" },
            ],
            limit: 1,
          },
          derive: [{ as: "outstanding", value: { sub: [{ col: "billed" }, { col: "paid" }] }, format: "money" }],
          encode: { value: "outstanding", format: "money" },
        },
      },
      {
        width: "third",
        spec: {
          component: "kpi",
          title: t("Overdue receivables"),
          data: {
            scan: "invoices",
            where: [...unpaid, ["due_on", "<", { today: 0 }]],
            measures: [
              { sum: "amount", as: "billed" },
              { sum: "paid_amount", as: "paid" },
            ],
            limit: 1,
          },
          derive: [{ as: "overdue", value: { sub: [{ col: "billed" }, { col: "paid" }] }, format: "money" }],
          encode: { value: "overdue", format: "money" },
          highlight: [{ field: "overdue", op: ">", value: 0, tone: "bad" }],
        },
      },
      {
        width: "half",
        spec: {
          component: "table",
          title: t("Overdue customer invoices"),
          data: {
            scan: "invoices",
            join: [{ on: "customer_id", to: "customers" }],
            where: [...unpaid, ["due_on", "<", { today: 0 }]],
            select: ["id", "number", "customers.name", "due_on", "amount", "paid_amount"],
            orderBy: [["due_on", "asc"]],
            limit: 50,
          },
          derive: [
            { as: "outstanding", value: { sub: [{ col: "amount" }, { col: "paid_amount" }] }, label: t("outstanding"), format: "money" },
            { as: "days_overdue", value: { daysSince: "due_on" }, label: t("days overdue"), format: "number" },
          ],
          encode: {
            columns: [{ field: "number" }, { field: "customers.name" }, { field: "due_on", format: "date" }, { field: "outstanding" }, { field: "days_overdue" }],
          },
          highlight: [
            { field: "days_overdue", op: ">", value: 30, tone: "bad" },
            { field: "days_overdue", op: ">", value: 0, tone: "warn" },
          ],
          onClick: { navigate: "open.invoice", args: { invoiceId: { field: "id" } } },
        },
      },
      {
        width: "half",
        spec: {
          component: "table",
          title: t("Supplier payments due in the next 30 days"),
          data: {
            scan: "bills",
            join: [{ on: "supplier_id", to: "suppliers" }],
            where: [
              ["status", "!=", "paid"],
              ["due_on", ">=", { today: 0 }],
              ["due_on", "<=", { today: 30 }],
            ],
            select: ["number", "suppliers.name", "due_on", "amount"],
            orderBy: [["due_on", "asc"]],
            limit: 50,
          },
          derive: [{ as: "days_left", value: { daysUntil: "due_on" }, label: t("days left"), format: "number" }],
          encode: {
            columns: [{ field: "number" }, { field: "suppliers.name" }, { field: "due_on", format: "date" }, { field: "amount", format: "money" }, { field: "days_left" }],
          },
          highlight: [{ field: "days_left", op: "<=", value: 7, tone: "warn" }],
        },
      },
      {
        width: "full",
        spec: {
          component: "bar",
          title: t("Revenue and net income by month"),
          ...monthly,
          encode: { x: "issued_on", y: ["revenue", "net_income"] },
        },
      },
      {
        width: "half",
        spec: {
          component: "bar",
          title: t("Net profit margin by month"),
          ...monthly,
          encode: { x: "issued_on", y: "net_margin", format: "percent" },
          highlight: [{ field: "net_margin", op: "<", value: 0, tone: "bad" }],
        },
      },
      {
        width: "half",
        spec: {
          component: "table",
          title: t("Monthly comparison"),
          ...monthly,
          encode: {
            columns: [
              { field: "issued_on", label: t("month"), format: "month" },
              { field: "revenue", format: "money" },
              { field: "expenses", format: "money" },
              { field: "net_income" },
              { field: "net_margin" },
            ],
          },
          highlight: [{ field: "net_income", op: "<", value: 0, tone: "bad" }],
        },
      },
    ],
    gaps: [{ what: t("Live bank balances (the cash card shows balances as recorded in the app)"), reason: "outside_data" }],
  },
  manifest: { reads: ["bank_accounts", "invoices", "customers", "bills", "suppliers"], acts: [] },
  placement: { slot: "nav.primary", label: t("Early warning") },
} as const;

/** Revenue (invoices) and expenses (bills) by month, and net income: shared by the trend, bridge and runway cards. */
const net = {
  data: monthly.data,
  combine: monthly.combine,
  derive: [{ as: "net_income", value: { sub: [{ col: "revenue" }, { col: "expenses" }] }, label: t("net income"), format: "money" }],
} as const;

const notVoid = ["status", "!=", "void"] as const;

/**
 * A finance analysis board made only of general parts: window columns
 * (change on the month before, running totals, moving averages, rank),
 * labels from conditions (aging bands), regrouping with top N + Other, a
 * forecast step, OR groups, text search, a date range, click-to-filter,
 * HAVING, median, pie, heatmap, waterfall, gauge, tabs, and calculator
 * numbers read from the data (cash runway). Nothing here is specific to
 * finance: each part works on any contract's fields.
 */
export const analysisDraft = {
  kind: "spec",
  body: {
    component: "board",
    title: t("Finance analysis"),
    tabs: [t("Trends"), t("Customers"), t("Cash")],
    params: {
      period: { control: "dateRange", label: t("Issued"), default: { from: null, to: null } },
      q: { control: "text", label: t("Search") },
      customer: { control: "pick", label: t("Customer") },
    },
    blocks: [
      {
        width: "full",
        tab: 0,
        spec: {
          component: "line",
          title: t("Revenue with 3-month average"),
          data: monthly.data,
          derive: [{ as: "avg_3m", window: { fn: "moving", of: "revenue", order: "issued_on", n: 3 }, label: t("3-month average"), format: "money" }],
          encode: { x: "issued_on", y: ["revenue", "avg_3m"], format: "money" },
        },
      },
      {
        width: "full",
        tab: 0,
        spec: {
          component: "table",
          title: t("Month over month"),
          ...net,
          derive: [
            ...net.derive,
            { as: "prev_revenue", window: { fn: "prev", of: "revenue", order: "issued_on" }, label: t("revenue, month before"), format: "money" },
            { as: "change", value: { pct: [{ sub: [{ col: "revenue" }, { col: "prev_revenue" }] }, { col: "prev_revenue" }] }, label: t("change"), format: "percent" },
            {
              as: "ytd",
              window: { fn: "running", of: "revenue", order: "issued_on", partition: [{ col: "issued_on", bucket: "year" }] },
              label: t("revenue, year to date"),
              format: "money",
            },
          ],
          encode: {
            columns: [{ field: "issued_on", format: "date" }, { field: "revenue", format: "money" }, { field: "change" }, { field: "ytd" }, { field: "net_income" }],
          },
          highlight: [
            { when: [["net_income", "<", 0]], tone: "bad" },
            { when: [["change", "<", -10]], tone: "warn" },
          ],
        },
      },
      {
        width: "half",
        tab: 1,
        spec: {
          component: "pie",
          title: t("Revenue by customer"),
          data: {
            scan: "invoices",
            join: [{ on: "customer_id", to: "customers" }],
            where: [notVoid],
            groupBy: ["customers.name"],
            measures: [{ sum: "amount", as: "revenue" }],
            orderBy: [["revenue", "desc"]],
            limit: 50,
          },
          steps: [{ top: { n: 3, rest: { into: "customers.name", label: t("Other customers") } } }],
          encode: { label: "customers.name", value: "revenue", donut: true, format: "money" },
          onClick: { set: "customer", value: { field: "customers.name" } },
        },
      },
      {
        width: "half",
        tab: 1,
        spec: {
          component: "heatmap",
          title: t("Revenue by customer and month"),
          data: {
            scan: "invoices",
            join: [{ on: "customer_id", to: "customers" }],
            where: [notVoid],
            groupBy: ["customers.name", "issued_on"],
            bucket: { issued_on: "month" },
            measures: [{ sum: "amount", as: "revenue" }],
            limit: 200,
          },
          encode: { x: "issued_on", y: "customers.name", value: "revenue", format: "money" },
        },
      },
      {
        width: "full",
        tab: 1,
        spec: {
          component: "table",
          title: t("Unpaid invoices by age"),
          data: {
            scan: "invoices",
            join: [{ on: "customer_id", to: "customers" }],
            where: [
              ["status", "=", "sent"],
              ["issued_on", ">=", { param: "period", part: "from", optional: true }],
              ["issued_on", "<=", { param: "period", part: "to", optional: true }],
              ["customers.name", "=", { param: "customer", optional: true }],
              {
                any: [
                  ["number", "contains", { param: "q", optional: true }],
                  ["customers.name", "contains", { param: "q", optional: true }],
                ],
              },
            ],
            select: ["id", "number", "customers.name", "due_on", "amount", "paid_amount"],
            orderBy: [["due_on", "asc"]],
            limit: 100,
          },
          derive: [
            { as: "outstanding", value: { sub: [{ col: "amount" }, { col: "paid_amount" }] }, label: t("outstanding"), format: "money" },
            { as: "days_overdue", value: { daysSince: "due_on" }, label: t("days overdue"), format: "number" },
            {
              as: "age",
              label: t("age"),
              cases: [
                { when: [["days_overdue", ">", 60]], then: t("over 60 days") },
                { when: [["days_overdue", ">", 30]], then: t("31–60 days") },
                { when: [["days_overdue", ">", 0]], then: t("1–30 days") },
              ],
              else: t("not due"),
            },
            { as: "size_rank", window: { fn: "rank", of: "outstanding" }, label: t("rank by size"), format: "number" },
          ],
          encode: {
            columns: [{ field: "number" }, { field: "customers.name" }, { field: "due_on", format: "date" }, { field: "outstanding" }, { field: "age" }, { field: "size_rank" }],
          },
          highlight: [{ when: [["days_overdue", ">", 60]], tone: "bad" }],
        },
      },
      {
        width: "half",
        tab: 1,
        spec: {
          component: "bar",
          title: t("Customers billed over 10,000"),
          data: {
            scan: "invoices",
            join: [{ on: "customer_id", to: "customers" }],
            where: [notVoid],
            groupBy: ["customers.name"],
            measures: [
              { sum: "amount", as: "billed" },
              { percentile: "amount", p: 0.5, as: "median_invoice" },
            ],
            having: [["billed", ">", 10000]],
            orderBy: [["billed", "desc"]],
            limit: 20,
          },
          encode: { x: "customers.name", y: "billed", format: "money" },
        },
      },
      {
        width: "full",
        tab: 2,
        spec: {
          component: "metrics",
          title: t("Cash runway"),
          items: [
            { id: "cash", label: t("Cash"), from: { data: { scan: "bank_accounts", measures: [{ sum: "balance", as: "cash" }], limit: 1 }, col: "cash" }, format: "money" },
            {
              id: "burn",
              label: t("Average monthly bills"),
              from: {
                data: { scan: "bills", groupBy: ["issued_on"], bucket: { issued_on: "month" }, measures: [{ sum: "amount", as: "expenses" }], limit: 24 },
                col: "expenses",
                reduce: "avg",
              },
              format: "money",
            },
            {
              id: "runway",
              label: t("Months of bills covered by cash"),
              value: { div: [{ col: "cash" }, { col: "burn" }] },
              format: "number",
              highlight: [
                { op: "<", value: 3, tone: "bad" },
                { op: "<", value: 6, tone: "warn" },
              ],
            },
          ],
        },
      },
      {
        width: "half",
        tab: 2,
        spec: {
          component: "waterfall",
          title: t("Net income, month by month"),
          ...net,
          encode: { x: "issued_on", value: "net_income", total: t("Net over the period"), format: "money" },
        },
      },
      {
        width: "half",
        tab: 2,
        spec: {
          component: "line",
          title: t("Revenue with a 3-month forecast"),
          data: monthly.data,
          steps: [{ forecast: { along: "issued_on", periods: 3, cols: ["revenue"], flag: "forecast" } }],
          encode: { x: "issued_on", y: "revenue", format: "money" },
        },
      },
      {
        width: "third",
        tab: 2,
        spec: {
          component: "gauge",
          title: t("Share of billing collected"),
          data: {
            scan: "invoices",
            where: [notVoid],
            measures: [
              { sum: "amount", as: "billed" },
              { sum: "paid_amount", as: "paid" },
            ],
            limit: 1,
          },
          derive: [{ as: "collected", value: { pct: [{ col: "paid" }, { col: "billed" }] }, label: t("collected"), format: "percent" }],
          encode: { value: "collected", max: 100, target: 90, format: "percent" },
          highlight: [{ field: "collected", op: "<", value: 70, tone: "warn" }],
        },
      },
    ],
  },
  manifest: { reads: ["invoices", "customers", "bills", "bank_accounts"], acts: [] },
  placement: { slot: "dashboard.main" },
} as const;
