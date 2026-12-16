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
