import { describe, expect, it } from "vitest";
import { toManifest } from "@crasi/bisque-contract";
import { contract, derivedResources, sankeyDraft, seedStore } from "@crasi/bisque-fixture-4caster";
import { recordNumbers, scanCustody } from "../src/inspector/custody";

const manifest = toManifest(contract);
const store = seedStore();
const records = { ...store, sales: derivedResources.sales(store) };
const contractRef = { app: "4caster", version: "1.3.0", hash: "a1b2c3d4".repeat(8) };
const product = store.products[0].name;
const request = (extra: Record<string, unknown> = {}) => ({
  prompt: "sales chart",
  context: { page: "/", locale: "en", values: { month: "2026-10-01" } },
  contract: contractRef,
  history: [],
  ...extra,
});
const scan = (r: unknown) => scanCustody(r, records, manifest);

describe("custody scan", () => {
  it("passes an ordinary request: dates, hashes, versions and shared values are not record values", () => {
    const r = scan(request({ sharedValues: { "key_accounts.name": store.key_accounts.map((k) => k.name) } }));
    expect(r.leaked).toEqual([]);
    expect(r.shared["key_accounts.name"]).toBe(store.key_accounts.length);
    expect(r.checked.text).toBeGreaterThan(0);
    expect(r.checked.numbers).toBeGreaterThan(0);
  });

  it("flags a record's text outside the prompt, and treats it as a disclosure inside the prompt", () => {
    const leaked = scan(request({ context: { locale: "en", values: { month: product } } }));
    expect(leaked.leaked).toContainEqual(expect.objectContaining({ path: "context.values.month", value: product, field: "products.name" }));
    const typed = scan(request({ prompt: `how is ${product} doing?` }));
    expect(typed.leaked).toEqual([]);
    expect(typed.typed).toContainEqual(expect.objectContaining({ path: "prompt", value: product }));
  });

  it("flags a record's number, including one from a derived resource", () => {
    const value = records.sales.map((s) => s.value_ron as number).find((n) => recordNumbers(records, manifest).get(String(n)));
    expect(value).toBeDefined();
    const asNumber = scan(request({ context: { locale: "en", values: { month: value } } }));
    expect(asNumber.leaked.map((h) => h.value)).toContain(String(value));
    const inText = scan(request({ context: { locale: "en", page: `/total/${value}`, values: {} } }));
    expect(inText.leaked.map((h) => h.value)).toContain(String(value));
  });

  it("does not match a number inside a longer token", () => {
    const value = [...recordNumbers(records, manifest).keys()].find((n) => /^\d+$/.test(n))!;
    const r = scan(request({ context: { locale: "en", page: `/x${value}/${value}1/1.${value}/${value}-a`, values: {} } }));
    expect(r.leaked.filter((h) => h.value === value)).toEqual([]);
  });

  it("skips numbers that occur anywhere by chance", () => {
    const numbers = recordNumbers({ sales: [{ value_ron: 42 }, { value_ron: 500 }, { value_ron: 2026 }, { value_ron: 1868 }, { value_ron: 12.5 }] }, manifest);
    expect([...numbers.keys()].sort()).toEqual(["12.5", "1868"]);
  });

  it("reports a number in the draft under revision as a possible match, not a leak", () => {
    const value = Number([...recordNumbers(records, manifest).keys()].find((n) => /^\d+$/.test(n)));
    const current = structuredClone(sankeyDraft) as { body: { data: { limit: number } } };
    current.body.data.limit = value;
    const r = scan(request({ current }));
    expect(r.leaked.filter((h) => h.value === String(value))).toEqual([]);
    expect(r.possible).toContainEqual(expect.objectContaining({ path: "current.body.data.limit", value: String(value) }));
  });

  it("does not mistake part of a longer token for a record value", () => {
    const records = { stock_lots: [{ product_id: "p_08" }] };
    // A random proposal id can begin with a real id, and that says nothing about the record.
    expect(scanCustody({ proposal: "p_086b48fd-67d1-45a8-8454-c50b28bb098c" }, records, manifest).leaked).toEqual([]);
    expect(scanCustody({ note: "see p_08, it is low" }, records, manifest).leaked.map((h) => h.value)).toEqual(["p_08"]);
  });
});
