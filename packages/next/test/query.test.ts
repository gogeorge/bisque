import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { toManifest } from "@bisque/contract";
import { type Row, scopedTable } from "@bisque/ir";
// The browser half, by path: @bisque/next does not depend on the React package.
import { httpQueryTransport, remoteExecutor } from "../../react/src/remote";
import { contract, DEMO_TODAY, derivedResources, sankeyDraft, seedStore } from "../../../examples/4caster-fixture/src";
import { createQueryRoute, type QuerySession } from "../src/query";

const manifest = toManifest(contract);
const store = seedStore({ today: DEMO_TODAY });
const ir = sankeyDraft.body.data;

const memorySession = (role = "member"): QuerySession => ({
  manifest,
  role,
  load: async (r) => (derivedResources as Record<string, (s: typeof store) => Row[]>)[r]?.(store) ?? (store as unknown as Record<string, Row[]>)[r] ?? [],
});

function sqliteSession(): QuerySession {
  const db = new DatabaseSync(":memory:");
  const accounts = store.key_accounts;
  db.exec("create table key_accounts (tenant text, id text, code text, name text)");
  const insert = db.prepare("insert into key_accounts values (?, ?, ?, ?)");
  for (const a of accounts) insert.run("stv", a.id, a.code, a.name);
  insert.run("other", "ka_x", "X", "Someone else's account");
  return {
    manifest,
    role: "member",
    dialect: "sqlite",
    from: (r) => scopedTable(r, { tenant: "stv" }),
    query: async (text, values) => db.prepare(text).all(...(values as never[])) as Row[],
  };
}

/** The route mounted at /api/views/query, called through the browser transport. */
function mount(session: QuerySession | null, onError?: (e: unknown) => void) {
  const route = createQueryRoute(async () => session, { onError });
  const fetch = (async (url: string, init: RequestInit) => {
    const req = new Request(new URL(url, "https://host.example"), init);
    return req.method === "GET" ? route.GET(req) : route.POST(req);
  }) as typeof globalThis.fetch;
  return { route, transport: httpQueryTransport("/api/views/query", { fetch }) };
}

describe("createQueryRoute", () => {
  it("runs a query for remoteExecutor and serves shared values (load)", async () => {
    const { transport } = mount(memorySession());
    const res = await remoteExecutor(transport).run(ir as never, { manifest, params: { month: "2026-10-01" }, today: DEMO_TODAY });
    expect(res.rows.length).toBeGreaterThan(0);
    expect(await transport.distinct!("key_accounts", "name")).toContain("Alder Foods");
  });

  it("runs in the database with from and query, scoped to the session's tenant", async () => {
    const { transport } = mount(sqliteSession());
    const res = await transport.query({ ir: { scan: "key_accounts", select: ["name"], orderBy: [["name", "asc"]], limit: 100 } as never });
    expect(res.rows.map((r) => r.name)).toEqual(store.key_accounts.map((a) => a.name).sort());
    expect(await transport.distinct!("key_accounts", "name")).not.toContain("Someone else's account");
  });

  it("answers 401 without a session, and 400 with the problems for a refused query", async () => {
    expect((await mount(null).route.POST(new Request("https://h/q", { method: "POST", body: JSON.stringify({ ir }) }))).status).toBe(401);
    const { route, transport } = mount(memorySession());
    const bad = await route.POST(new Request("https://h/q", { method: "POST", body: JSON.stringify({ ir: { scan: "sales", select: ["nope"], limit: 1 } }) }));
    expect(bad.status).toBe(400);
    expect((await bad.json()).problems[0]).toMatchObject({ code: "unknown_field" });
    await expect(transport.query({ ir: { scan: "sales", select: ["nope"], limit: 1 } as never })).rejects.toThrow(/query rejected: .*not a field/);
    await expect(transport.distinct!("products", "name")).rejects.toThrow(/not a shared field/);
  });

  it("refuses bodies that are not JSON or too large, and missing distinct parameters", async () => {
    const { route } = mount(memorySession());
    expect((await route.POST(new Request("https://h/q", { method: "POST", body: "{nope" }))).status).toBe(400);
    expect((await route.POST(new Request("https://h/q", { method: "POST", body: "x".repeat(70_000) }))).status).toBe(413);
    expect((await route.GET(new Request("https://h/q?resource=key_accounts"))).status).toBe(400);
  });

  it("hides other failures behind a 500 and reports them to the host", async () => {
    const errors: unknown[] = [];
    const failing: QuerySession = { manifest, role: "member", load: async () => Promise.reject(new Error("password=hunter2 at db.internal")) };
    const res = await mount(failing, (e) => errors.push(e)).route.POST(
      new Request("https://h/q", { method: "POST", body: JSON.stringify({ ir, params: { month: "2026-10-01" } }) }),
    );
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("hunter2");
    expect(errors).toHaveLength(1);
  });
});
