import type { Price, Store } from "./store";

/**
 * The host's own price logic, shaped like 4caster's `priceAt` in
 * `src/lib/calc.ts`: the latest price of a kind valid on or before the date,
 * for an account or (when accountId is null) the list price.
 */
export function priceAt(prices: Price[], productId: string, accountId: string | null, kind: Price["kind"], date: string): number | null {
  let best: Price | null = null;
  for (const p of prices) {
    if (p.product_id !== productId || p.kind !== kind || p.key_account_id !== accountId) continue;
    if (p.valid_from > date) continue;
    if (!best || p.valid_from > best.valid_from) best = p;
  }
  return best ? Number(best.price) : null;
}

/** The account's negotiated price if it has one, else the list price. */
export function sellPrice(s: Store, productId: string, accountId: string, date: string): number {
  return priceAt(s.prices, productId, accountId, "sell", date) ?? priceAt(s.prices, productId, null, "sell", date) ?? 0;
}

/**
 * Derived resources (issue I3): host functions bound in the executor. The
 * `sales` resource values each order line with the host's own price logic,
 * so artifacts and 4caster's screens can never disagree about "sales".
 */
export const derivedResources = {
  sales: (s: Store) =>
    s.order_lines.map((l) => ({
      id: l.id,
      product_id: l.product_id,
      key_account_id: l.key_account_id,
      month: l.month,
      qty_pieces: l.qty_pieces,
      value_ron: round2(l.qty_pieces * (l.unit_price ?? sellPrice(s, l.product_id, l.key_account_id, l.delivery_date))),
    })),
};

/**
 * What 4caster's month table shows as the month's sales total, computed the
 * way the host screen does (per product row, then summed). Used as the
 * fixture check that the derived resource matches the host (M0, H7).
 */
export function monthTableSalesTotal(s: Store, month: string): number {
  const perProduct = new Map<string, number>();
  for (const l of s.order_lines) {
    if (l.month !== month) continue;
    const v = round2(l.qty_pieces * (l.unit_price ?? sellPrice(s, l.product_id, l.key_account_id, l.delivery_date)));
    perProduct.set(l.product_id, (perProduct.get(l.product_id) ?? 0) + v);
  }
  return round2([...perProduct.values()].reduce((a, b) => a + b, 0));
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
