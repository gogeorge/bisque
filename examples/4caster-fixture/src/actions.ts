import type { IntentContext, IntentHandler } from "@crasi/bisque-core";
import type { Campaign, Note, Price, Store } from "./store";

/**
 * A tiny observable holder for the store, standing in for 4caster's
 * DataProvider + Supabase Realtime: every write bumps `version`, which is the
 * executor's memo key (issue I9).
 */
export function createHostState(initial: Store) {
  let state = initial;
  const subs = new Set<() => void>();
  return {
    get: () => state,
    update(fn: (s: Store) => Partial<Store>) {
      state = { ...state, ...fn(state), version: state.version + 1 };
      subs.forEach((f) => f());
    },
    subscribe(f: () => void) {
      subs.add(f);
      return () => void subs.delete(f);
    },
  };
}

export type HostState = ReturnType<typeof createHostState>;

let seq = 0;
const nextId = (p: string) => `${p}_${Date.now().toString(36)}${(++seq).toString(36)}`;

function audit(h: HostState, table: string, rowId: string, op: "INSERT" | "UPDATE" | "DELETE", ctx: IntentContext | null) {
  h.update((s) => ({
    audit_log: [...s.audit_log, { id: s.audit_log.length + 1, table_name: table, row_id: rowId, op, artifact_id: ctx?.artifactId ?? null, at: new Date().toISOString() }],
  }));
}

/**
 * The write paths, extracted the way §7.3 S4 describes: one function per
 * write, called by the host's own forms and by Bisque alike, each returning
 * `undo` so toast-undo intents can reverse it.
 */
export function createActions(h: HostState) {
  const addNote: IntentHandler<{ productId: string; body: string; kind: Note["kind"] }> = (a, ctx) => {
    const note: Note = { id: nextId("n"), kind: a.kind, product_id: a.productId, body: a.body.trim(), created_at: new Date().toISOString() };
    h.update((s) => ({ notes: [...s.notes, note] }));
    audit(h, "notes", note.id, "INSERT", ctx);
    return {
      id: note.id,
      undo: () => {
        h.update((s) => ({ notes: s.notes.filter((n) => n.id !== note.id) }));
        audit(h, "notes", note.id, "DELETE", ctx);
      },
    };
  };

  const saveCampaignDraft: IntentHandler<{
    name: string;
    type: Campaign["type"];
    productIds: string[];
    keyAccountIds: string[];
    dateFrom: string;
    dateTo: string;
    discountPct?: number;
  }> = (a, ctx) => {
    const c: Campaign = {
      id: nextId("c"),
      name: a.name,
      type: a.type,
      product_ids: a.productIds,
      key_account_ids: a.keyAccountIds,
      date_from: a.dateFrom,
      date_to: a.dateTo,
      discount_pct: a.discountPct ?? null,
      status: "planned",
    };
    h.update((s) => ({ campaigns: [...s.campaigns, c] }));
    audit(h, "campaigns", c.id, "INSERT", ctx);
    return {
      id: c.id,
      undo: () => {
        h.update((s) => ({ campaigns: s.campaigns.filter((x) => x.id !== c.id) }));
        audit(h, "campaigns", c.id, "DELETE", ctx);
      },
    };
  };

  /**
   * Mirrors 4caster's price cell (`cells.tsx`): update a price already set for
   * the same date, insert one otherwise. A Bisque grid and the native cell
   * must behave identically, so both call this.
   */
  const setPrice: IntentHandler<{ productId: string; keyAccountId: string | null; validFrom: string; price: number }> = (a, ctx) => {
    const s = h.get();
    const existing = s.prices.find((p) => p.product_id === a.productId && p.key_account_id === a.keyAccountId && p.kind === "sell" && p.valid_from === a.validFrom);
    if (existing) {
      const before = existing.price;
      h.update((st) => ({ prices: st.prices.map((p) => (p.id === existing.id ? { ...p, price: a.price } : p)) }));
      audit(h, "prices", existing.id, "UPDATE", ctx);
      return { id: existing.id, undo: () => h.update((st) => ({ prices: st.prices.map((p) => (p.id === existing.id ? { ...p, price: before } : p)) })) };
    }
    const row: Price = { id: nextId("pr"), product_id: a.productId, key_account_id: a.keyAccountId, kind: "sell", valid_from: a.validFrom, price: a.price };
    h.update((st) => ({ prices: [...st.prices, row] }));
    audit(h, "prices", row.id, "INSERT", ctx);
    return { id: row.id, undo: () => h.update((st) => ({ prices: st.prices.filter((p) => p.id !== row.id) })) };
  };

  return { "note.add": addNote, "campaign.draft": saveCampaignDraft, "price.set": setPrice };
}
