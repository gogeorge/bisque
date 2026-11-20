import { describe, expect, it } from "vitest";
import type { Artifact } from "@bisque/spec";
import { sankeyDraft } from "../../../examples/4caster-fixture/src";
import { localStorageArtifactStore, memoryArtifactStore, RevisionConflict, supabaseArtifactStore } from "../src";

/** Records what the store asks of Supabase. Queries find no rows; `rpc` answers with `rpcResult`. */
function fakeSupabase(rpcResult: { data?: unknown; error?: { code: string } | null }, head: unknown = null) {
  const calls: { op: string; args: unknown[] }[] = [];
  const query = (): any =>
    new Proxy(
      {},
      {
        get: (_, op: string) => {
          if (op === "then") return (ok: (v: unknown) => void) => ok({ data: [], error: null });
          return (...args: unknown[]) => {
            calls.push({ op, args });
            return op === "maybeSingle" ? Promise.resolve({ data: head, error: null }) : query();
          };
        },
      },
    );
  return {
    calls,
    from: (table: string) => {
      calls.push({ op: "from", args: [table] });
      return query();
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ op: "rpc", args: [fn, args] });
      return { data: null, error: null, ...rpcResult };
    },
  };
}

const artifact = {
  id: "a1",
  rev: 2,
  tenant: "stv-foods",
  owner: "ana",
  visibility: "private",
  status: "live",
  draft: sankeyDraft,
  contractVersion: "1.3.0",
  format: 1,
  createdAt: "2026-11-01",
  updatedAt: "2026-11-02",
  updatedBy: "ana",
} as unknown as Artifact;

describe("supabaseArtifactStore", () => {
  it("saves through the database function, which assigns the revision", async () => {
    const sb = fakeSupabase({ data: 3 });
    const saved = await supabaseArtifactStore(sb).saveRevision(artifact, 2);
    expect(saved.rev).toBe(3);
    const rpc = sb.calls.find((c) => c.op === "rpc")!;
    expect(rpc.args[0]).toBe("bisque_artifacts_save");
    expect(rpc.args[1]).toMatchObject({ p_expected_rev: 2, p_row: { id: "a1", slot: sankeyDraft.placement.slot } });
    expect(rpc.args[1]).not.toHaveProperty("p_row.is_head");
    // No separate insert or head flip from the client.
    expect(sb.calls.some((c) => c.op === "insert" || c.op === "update")).toBe(false);
  });

  it("turns a moved head or a racing first save into a RevisionConflict", async () => {
    for (const code of ["40001", "23505"]) {
      await expect(supabaseArtifactStore(fakeSupabase({ error: { code } })).saveRevision(artifact, 2)).rejects.toBeInstanceOf(RevisionConflict);
    }
    await expect(supabaseArtifactStore(fakeSupabase({ error: { code: "42501" } })).saveRevision(artifact, 2)).rejects.not.toBeInstanceOf(RevisionConflict);
  });

  it("lists without each view's prompt history, and a save of a listed view keeps the stored one", async () => {
    const listing = fakeSupabase({});
    await supabaseArtifactStore(listing).list({ tenant: "stv-foods", user: "ana" });
    const columns = String(listing.calls.find((c) => c.op === "select")!.args[0]);
    expect(columns.split(",")).toContain("draft");
    expect(columns.split(",")).not.toContain("history");

    const history = [{ role: "user", text: "sales by key account" }];
    const sb = fakeSupabase({ data: 3 }, { history });
    await supabaseArtifactStore(sb).saveRevision({ ...artifact, history: undefined }, 2);
    expect(sb.calls.find((c) => c.op === "rpc")!.args[1]).toMatchObject({ p_row: { history } });
    // A history the caller does give is saved as given, with no extra read.
    const given = fakeSupabase({ data: 3 });
    await supabaseArtifactStore(given).saveRevision({ ...artifact, history: [] }, 2);
    expect(given.calls.some((c) => c.op === "select")).toBe(false);
  });

  it("quotes the user id in the visibility filter", async () => {
    const sb = fakeSupabase({});
    await supabaseArtifactStore(sb).list({ tenant: "stv-foods", user: 'x,visibility.eq.private"' });
    const or = sb.calls.find((c) => c.op === "or")!;
    expect(or.args[0]).toBe('owner.eq."x,visibility.eq.private\\"",visibility.eq.workspace');
  });
});

const mk = (over: Partial<Artifact>): Artifact => ({ ...artifact, rev: 0, ...over }) as Artifact;

describe("memoryArtifactStore", () => {
  it("lists the user's own and the workspace's live or broken artifacts, oldest first, by tenant and slot", async () => {
    const s = memoryArtifactStore();
    const save = (over: Partial<Artifact>) => s.saveRevision(mk(over), null);
    await save({ id: "mine", createdAt: "2026-11-03" });
    await save({ id: "shared", owner: "mihai", visibility: "workspace", createdAt: "2026-11-01" });
    await save({ id: "theirs", owner: "mihai", visibility: "private" });
    await save({ id: "broken", status: "broken", createdAt: "2026-11-02" });
    await save({ id: "off", status: "disabled" });
    await save({ id: "elsewhere", tenant: "other" });
    await save({ id: "other-slot", draft: { ...sankeyDraft, placement: { ...sankeyDraft.placement, slot: "nav" } } as unknown as Artifact["draft"] });
    const ids = async (slot?: string) => (await s.list({ tenant: "stv-foods", user: "ana", ...(slot ? { slot } : {}) })).map((a) => a.id);
    expect(await ids(sankeyDraft.placement.slot)).toEqual(["shared", "broken", "mine"]);
    expect(await ids()).toContain("other-slot");
  });

  it("compares and sets the revision, keeping every revision in history", async () => {
    const s = memoryArtifactStore();
    const first = await s.saveRevision(mk({}), null);
    expect(first.rev).toBe(1);
    await expect(s.saveRevision(mk({}), null)).rejects.toBeInstanceOf(RevisionConflict);
    const second = await s.saveRevision({ ...first, visibility: "workspace" }, 1);
    expect(second.rev).toBe(2);
    const conflict = await s.saveRevision(first, 1).catch((e) => e);
    expect(conflict).toBeInstanceOf(RevisionConflict);
    expect(conflict.current.rev).toBe(2);
    expect((await s.history("a1")).map((r) => [r.rev, r.visibility])).toEqual([
      [1, "private"],
      [2, "workspace"],
    ]);
  });

  it("archives out of the list, hides per user, and notifies subscribers until they leave", async () => {
    const s = memoryArtifactStore();
    let calls = 0;
    const leave = s.subscribe!(() => calls++);
    await s.saveRevision(mk({}), null);
    await s.setHidden("a1", "ana", true);
    await s.setHidden("a1", "ana", true);
    expect((await s.get("a1"))?.hiddenBy).toEqual(["ana"]);
    await s.setHidden("a1", "ana", false);
    expect((await s.get("a1"))?.hiddenBy).toEqual([]);
    await s.setHidden("missing", "ana", true);
    leave();
    await s.archive("a1", "ana");
    // The save and three visibility changes; not the missing id, nor anything after leaving.
    expect(calls).toBe(4);
    expect(await s.list({ tenant: "stv-foods", user: "ana" })).toEqual([]);
    expect((await s.get("a1"))?.status).toBe("archived");
  });
});

describe("localStorageArtifactStore", () => {
  it("survives a new store instance under the same key, and not under another", async () => {
    localStorage.clear();
    await localStorageArtifactStore("k1").saveRevision(mk({}), null);
    expect((await localStorageArtifactStore("k1").get("a1"))?.rev).toBe(1);
    expect(await localStorageArtifactStore("k2").get("a1")).toBeUndefined();
  });

  it("starts empty on corrupt storage and keeps working when writes fail", async () => {
    localStorage.setItem("bad", "{not json");
    const s = localStorageArtifactStore("bad");
    expect(await s.list({ tenant: "stv-foods", user: "ana" })).toEqual([]);
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    try {
      expect((await s.saveRevision(mk({}), null)).rev).toBe(1);
      expect((await s.get("a1"))?.rev).toBe(1);
    } finally {
      Storage.prototype.setItem = setItem;
    }
  });
});
