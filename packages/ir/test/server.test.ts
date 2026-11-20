import { describe, expect, it } from "vitest";
import { toManifest } from "@bisque/contract";
import { contract, derivedResources, seedStore, DEMO_TODAY } from "../../../examples/4caster-fixture/src";
import { memoryExecutor, serveDistinct, serveQuery, type Row } from "../src";

const m = toManifest(contract);
const store = seedStore({ today: DEMO_TODAY });
const rowsOf = (r: string): Row[] => (derivedResources as Record<string, (s: typeof store) => Row[]>)[r]?.(store) ?? (store as unknown as Record<string, Row[]>)[r] ?? [];

const ir = {
  scan: "sales",
  join: [{ on: "key_account_id", to: "key_accounts" }],
  where: [["month", "=", { param: "month" }]],
  groupBy: ["key_accounts.name"],
  measures: [{ sum: "value_ron", as: "value" }],
  orderBy: [["value", "desc"]],
  limit: 20,
};

describe("serveQuery (server executor)", () => {
  it("returns what the in-memory executor returns, loading only touched resources", async () => {
    const loaded: string[] = [];
    const res = await serveQuery(
      { ir, params: { month: "2026-09-01" } },
      {
        manifest: m,
        role: "member",
        load: async (r) => {
          loaded.push(r);
          return rowsOf(r);
        },
      },
    );
    expect(loaded.sort()).toEqual(["key_accounts", "sales"]);
    const local = await memoryExecutor(() => store, derivedResources).run(ir as never, { manifest: m, params: { month: "2026-09-01" } });
    expect(res.rows).toEqual(local.rows);
    expect(res.rows.length).toBeGreaterThan(0);
  });

  it("validates before loading anything: undeclared joins and bad limits never reach the database", async () => {
    let calls = 0;
    const load = async () => {
      calls++;
      return [];
    };
    await expect(serveQuery({ ir: { ...ir, join: [{ on: "month", to: "products" }] } }, { manifest: m, role: "member", load })).rejects.toThrow(/query rejected/);
    await expect(serveQuery({ ir: { ...ir, limit: 10_000_000 } }, { manifest: m, role: "member", load })).rejects.toThrow(/limit/);
    await expect(serveQuery({ ir, params: { month: { evil: 1 } } }, { manifest: m, role: "member", load })).rejects.toThrow(/bad query request/);
    expect(calls).toBe(0);
  });

  it("serves distinct values only for shared fields", async () => {
    const load = async (r: string) => rowsOf(r);
    expect((await serveDistinct("key_accounts", "name", { manifest: m, role: "member", load })).length).toBeGreaterThan(0);
    await expect(serveDistinct("products", "name", { manifest: m, role: "member", load })).rejects.toThrow(/not a shared field/);
  });

  it("uses the role it is given, so a role that cannot read a resource loads nothing", async () => {
    const restricted = { ...m, resources: { ...m.resources, sales: { ...m.resources.sales, read: ["admin"] } } } as typeof m;
    let calls = 0;
    const load = async (r: string) => {
      calls++;
      return rowsOf(r);
    };
    await expect(serveQuery({ ir, params: { month: "2026-09-01" } }, { manifest: restricted, role: "member", load })).rejects.toThrow(/query rejected/);
    expect(calls).toBe(0);
    const ok = await serveQuery({ ir, params: { month: "2026-09-01" } }, { manifest: restricted, role: "admin", load });
    expect(ok.rows.length).toBeGreaterThan(0);
  });

  it("refuses request keys it does not know, such as a tenant or a resource name", async () => {
    const load = async (r: string) => rowsOf(r);
    await expect(serveQuery({ ir, tenant: "other" }, { manifest: m, role: "member", load })).rejects.toThrow(/bad query request/);
    await expect(serveQuery({ ir, today: "next tuesday" }, { manifest: m, role: "member", load })).rejects.toThrow(/bad query request/);
    await expect(serveQuery(null, { manifest: m, role: "member", load })).rejects.toThrow(/bad query request/);
  });

  it("distinct values drop nulls, repeat once and come sorted; the role and argument types are checked", async () => {
    const rows = [{ name: "b" }, { name: null }, { name: "a" }, { name: "b" }, {}] as Row[];
    expect(await serveDistinct("key_accounts", "name", { manifest: m, role: "member", load: async () => rows })).toEqual(["a", "b"]);
    const restricted = { ...m, resources: { ...m.resources, key_accounts: { ...m.resources.key_accounts, read: ["admin"] } } } as typeof m;
    await expect(serveDistinct("key_accounts", "name", { manifest: restricted, role: "member", load: async () => rows })).rejects.toThrow(/cannot read/);
    await expect(serveDistinct(["key_accounts"], "name", { manifest: m, role: "member", load: async () => rows })).rejects.toThrow(/not a shared field/);
  });
});
