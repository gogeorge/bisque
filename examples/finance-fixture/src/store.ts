/** A seeded finance store with overdue invoices, bills due soon and one loss-making month. */
export type Customer = { id: string; name: string };
export type Invoice = {
  id: string;
  number: string;
  customer_id: string;
  issued_on: string;
  due_on: string;
  amount: number;
  paid_amount: number;
  status: "draft" | "sent" | "paid" | "void";
};
export type Supplier = { id: string; name: string };
export type Bill = { id: string; number: string; supplier_id: string; issued_on: string; due_on: string; amount: number; status: "open" | "scheduled" | "paid" };
export type BankAccount = { id: string; name: string; balance: number };
export type FinanceStore = { customers: Customer[]; invoices: Invoice[]; suppliers: Supplier[]; bills: Bill[]; bank_accounts: BankAccount[] };

export const FINANCE_TODAY = "2026-11-20";
export const FINANCE_MONTHS = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"];
/** The month whose bills exceed its invoices, so net income and margin go negative. */
export const LOSS_MONTH = "2026-08-01";

function rng(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
}

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function seedFinance(seed = 11): FinanceStore {
  const r = rng(seed);
  const customers = ["Alder & Co", "Birch Retail", "Cedar Foods", "Dune Studio", "Elm Logistics"].map((name, i) => ({ id: `c${i + 1}`, name }));
  const suppliers = ["Packwell", "Northern Power", "Office Hub", "FreightOne"].map((name, i) => ({ id: `s${i + 1}`, name }));
  const invoices: Invoice[] = [];
  const bills: Bill[] = [];
  let n = 0;
  for (const month of FINANCE_MONTHS) {
    const loss = `${month}-01` === LOSS_MONTH;
    for (let i = 0; i < 6; i++) {
      const issued = `${month}-${String(2 + i * 4).padStart(2, "0")}`;
      const due = addDays(issued, 30);
      const amount = Math.round(1000 + r() * 4000);
      const past = due < FINANCE_TODAY;
      // Older invoices are mostly paid; a few stay sent past their due date.
      const status: Invoice["status"] = i === 5 && month === "2026-07" ? "void" : past && i % 3 !== 1 ? "paid" : "sent";
      invoices.push({
        id: `inv${++n}`,
        number: `INV-${1000 + n}`,
        customer_id: customers[i % customers.length].id,
        issued_on: issued,
        due_on: due,
        amount,
        paid_amount: status === "paid" ? amount : i === 4 ? Math.round(amount / 2) : 0,
        status,
      });
    }
    for (let i = 0; i < 4; i++) {
      const issued = `${month}-${String(3 + i * 6).padStart(2, "0")}`;
      const due = addDays(issued, 21 + i * 3);
      const amount = Math.round((loss ? 6000 : 1500) + r() * 1500);
      bills.push({
        id: `b${++n}`,
        number: `B-${500 + n}`,
        supplier_id: suppliers[i % suppliers.length].id,
        issued_on: issued,
        due_on: due,
        amount,
        status: due < FINANCE_TODAY ? "paid" : "open",
      });
    }
  }
  const bank_accounts = [
    { id: "a1", name: "Operating", balance: 18450.5 },
    { id: "a2", name: "Savings", balance: 25000 },
  ];
  return { customers, invoices, suppliers, bills, bank_accounts };
}
