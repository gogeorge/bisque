import { describe, expect, it } from "vitest";
import { toManifest } from "@crasi/bisque-contract";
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
});
