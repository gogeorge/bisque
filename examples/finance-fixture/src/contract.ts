import { defineBisque, ref, z } from "@bisquejs/contract";

/**
 * A small-business finance workspace: customers and their invoices,
 * suppliers and their bills, and bank accounts. Shaped like the bookkeeping
 * tools hosts ask Bisque about (a CFO early-warning page, receivables,
 * supplier payments); not any one product's schema.
 */
export const financeContract = defineBisque({
  app: "ledgerly",
  version: "1.0.0",
  locales: ["en"],
  defaultLocale: "en",
  glossary: {
    revenue: "Invoiced amounts (invoices.amount) in the month issued, excluding void invoices.",
    "net income": "Revenue minus supplier bills (bills.amount) in the same month.",
    receivables: "Unpaid part of sent invoices: amount minus paid_amount.",
  },
  resources: {
    customers: { label: "customers", fields: { id: z.string(), name: z.string().meta({ label: "customer" }) }, values: { name: "share" } },
    invoices: {
      label: "invoices",
      fields: {
        id: z.string(),
        number: z.string().meta({ label: "invoice" }),
        customer_id: ref("customers"),
        issued_on: z.string().date().meta({ label: "issue date" }),
        due_on: z.string().date().meta({ label: "due date" }),
        amount: z.number().meta({ label: "amount", unit: "EUR money" }),
        paid_amount: z.number().meta({ label: "paid", unit: "EUR money" }),
        status: z.enum(["draft", "sent", "paid", "void"]),
      },
      cap: 5000,
    },
    suppliers: { label: "suppliers", fields: { id: z.string(), name: z.string().meta({ label: "supplier" }) }, values: { name: "share" } },
    bills: {
      label: "supplier bills",
      fields: {
        id: z.string(),
        number: z.string().meta({ label: "bill" }),
        supplier_id: ref("suppliers"),
        issued_on: z.string().date().meta({ label: "bill date" }),
        due_on: z.string().date().meta({ label: "due date" }),
        amount: z.number().meta({ label: "amount", unit: "EUR money" }),
        status: z.enum(["open", "scheduled", "paid"]),
      },
      cap: 5000,
    },
    bank_accounts: {
      label: "bank accounts",
      fields: { id: z.string(), name: z.string().meta({ label: "account" }), balance: z.number().meta({ label: "balance", unit: "EUR money" }) },
    },
  },
  intents: {
    "invoice.remind": {
      describe: "Send the customer a payment reminder for one invoice",
      label: "Send reminder",
      args: z.object({ invoiceId: z.string() }),
      policy: "confirm",
      batch: 20,
    },
  },
  automations: { cadence: "day", timeZone: "Europe/Bucharest", channels: { email: { label: "email" } } },
  navigation: { "open.invoice": { describe: "Open the invoice", args: z.object({ invoiceId: z.string() }) } },
  context: {},
  slots: {
    "nav.primary": { accepts: ["page"], label: "in the sidebar" },
    "dashboard.main": { accepts: ["spec"], size: "wide", label: "on the dashboard" },
  },
});
