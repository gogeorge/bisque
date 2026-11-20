/**
 * A seeded, 4caster-shaped dataset. Types follow 4caster's `src/lib/types.ts`
 * (trimmed to the fields the contract exposes plus the ones derived logic
 * needs, such as `unit_price` and `prices`).
 */
export type KeyAccount = { id: string; code: string; name: string };
export type Product = { id: string; sku: string; name: string; brand: string | null; pieces_per_box: number; lead_time_days: number; active: boolean };
export type OrderLine = {
  id: string;
  product_id: string;
  key_account_id: string;
  delivery_date: string;
  month: string;
  qty_pieces: number;
  unit_price: number | null;
  note: string | null;
};
export type Price = { id: string; product_id: string; key_account_id: string | null; kind: "acquisition" | "sell"; valid_from: string; price: number };
export type Lot = { id: string; product_id: string; qty_pieces: number; expiry_date: string };
export type Campaign = {
  id: string;
  name: string;
  type: "discount" | "bundle" | "marketing" | "other";
  key_account_ids: string[];
  product_ids: string[];
  date_from: string;
  date_to: string;
  discount_pct: number | null;
  status: "planned" | "active" | "done" | "cancelled";
};
export type Note = { id: string; kind: "general" | "supplier_delay"; product_id: string | null; body: string; created_at: string };
export type AuditEntry = { id: number; table_name: string; row_id: string; op: "INSERT" | "UPDATE" | "DELETE"; artifact_id: string | null; at: string };

export type Store = {
  version: number;
  key_accounts: KeyAccount[];
  products: Product[];
  order_lines: OrderLine[];
  prices: Price[];
  stock_lots: Lot[];
  campaigns: Campaign[];
  notes: Note[];
  audit_log: AuditEntry[];
};

export function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PRODUCT_NAMES = [
  "Ciocolata X 100g",
  "Biscuiti Y 200g",
  "Napolitane Z 150g",
  "Ciocolata neagra 80g",
  "Bomboane fondante 250g",
  "Croissant cacao 60g",
  "Baton cereale 40g",
  "Ciocolata lapte 100g",
  "Biscuiti unt 120g",
  "Praline alune 180g",
  "Rulada vanilie 300g",
  "Fursecuri ovaz 175g",
  "Turta dulce 220g",
  "Jeleuri fructe 100g",
  "Halva 250g",
  "Ciocolata alba 90g",
  "Covrigei sare 150g",
  "Napolitane lamaie 130g",
  "Biscuiti integrali 160g",
  "Cozonac mini 400g",
  "Baton proteic 50g",
  "Ciocolata menta 100g",
  "Drajeuri 75g",
  "Caramele 200g",
];
const BRANDS = ["Dulcea", "Nordic", null, "Carpati"];

export type SeedOptions = {
  seed?: number;
  /** Replace product names, e.g. with canary tokens for the H3 custody test. */
  productNames?: string[];
  /** Text appended to every order note: where an A1 injection string would sit. */
  noteText?: string;
  months?: string[];
  today?: string;
};

export const DEFAULT_MONTHS = ["2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01"];
export const DEMO_TODAY = "2026-11-02";

export function seedStore(opts: SeedOptions = {}): Store {
  const rnd = mulberry32(opts.seed ?? 42);
  const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const key_accounts: KeyAccount[] = [
    { id: "ka_alder", code: "ALDER", name: "Alder Foods" },
    { id: "ka_brightway", code: "BRIGHT", name: "Brightway Markets" },
    { id: "ka_corvo", code: "CORVO", name: "Corvo Stores" },
    { id: "ka_dunmore", code: "DUNM", name: "Dunmore" },
  ];
  const names = opts.productNames ?? PRODUCT_NAMES;
  const products: Product[] = names.map((name, i) => ({
    id: `p_${String(i + 1).padStart(2, "0")}`,
    sku: `SKU${1000 + i}`,
    name,
    brand: BRANDS[i % BRANDS.length],
    pieces_per_box: pick([6, 12, 18, 24]),
    lead_time_days: pick([14, 21, 30, 45]),
    active: i % 11 !== 10,
  }));
  const months = opts.months ?? DEFAULT_MONTHS;
  const prices: Price[] = [];
  let pid = 0;
  for (const p of products) {
    const base = Math.round((3 + rnd() * 12) * 100) / 100;
    prices.push({ id: `pr_${++pid}`, product_id: p.id, key_account_id: null, kind: "sell", valid_from: months[0], price: base });
    prices.push({ id: `pr_${++pid}`, product_id: p.id, key_account_id: null, kind: "acquisition", valid_from: months[0], price: Math.round(base * 0.62 * 100) / 100 });
    // A price change mid-period, so "the price in force on the delivery date" matters.
    if (rnd() < 0.4) prices.push({ id: `pr_${++pid}`, product_id: p.id, key_account_id: null, kind: "sell", valid_from: months[2], price: Math.round(base * 1.08 * 100) / 100 });
    // Alder Foods has negotiated prices on some products.
    if (rnd() < 0.3)
      prices.push({ id: `pr_${++pid}`, product_id: p.id, key_account_id: "ka_alder", kind: "sell", valid_from: months[1], price: Math.round(base * 0.94 * 100) / 100 });
  }
  const order_lines: OrderLine[] = [];
  let oid = 0;
  for (const month of months) {
    for (const ka of key_accounts) {
      for (const p of products) {
        if (rnd() < (ka.id === "ka_dunmore" ? 0.35 : 0.65)) continue;
        const lines = 1 + Math.floor(rnd() * 3);
        for (let k = 0; k < lines; k++) {
          const day = 1 + Math.floor(rnd() * 27);
          order_lines.push({
            id: `ol_${++oid}`,
            product_id: p.id,
            key_account_id: ka.id,
            delivery_date: `${month.slice(0, 8)}${String(day).padStart(2, "0")}`,
            month,
            qty_pieces: p.pieces_per_box * (1 + Math.floor(rnd() * 20)),
            // Brightway Markets files carry their own unit price; others use the price list.
            unit_price: ka.id === "ka_brightway" && rnd() < 0.5 ? Math.round((3 + rnd() * 12) * 100) / 100 : null,
            note: opts.noteText ?? null,
          });
        }
      }
    }
  }
  const today = opts.today ?? DEMO_TODAY;
  const stock_lots: Lot[] = products.flatMap((p, i) => {
    const days = [6, 12, 19, 25, 41, 60, 95][i % 7];
    return [{ id: `lot_${i + 1}`, product_id: p.id, qty_pieces: p.pieces_per_box * (4 + (i % 9)), expiry_date: addDays(today, days) }];
  });
  const campaigns: Campaign[] = [
    {
      id: "c_1",
      name: "Back to school",
      type: "discount",
      key_account_ids: ["ka_corvo"],
      product_ids: [products[6].id, products[8].id],
      date_from: "2026-09-01",
      date_to: "2026-09-21",
      discount_pct: 12,
      status: "done",
    },
  ];
  return { version: 1, key_accounts, products, order_lines, prices, stock_lots, campaigns, notes: [], audit_log: [] };
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
