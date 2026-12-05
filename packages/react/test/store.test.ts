import { describe, expect, it } from "vitest";
import type { Artifact } from "@crasi/bisque-spec";
import { sankeyDraft } from "../../../examples/4caster-fixture/src";
import { RevisionConflict, supabaseArtifactStore } from "../src";

/** Records what the store asks of Supabase. Queries find no rows; `rpc` answers with `rpcResult`. */
function fakeSupabase(rpcResult: { data?: unknown; error?: { code: string } | null }) {
  const calls: { op: string; args: unknown[] }[] = [];
  const query = (): any =>
    new Proxy(
      {},
      {
        get: (_, op: string) => {
          if (op === "then") return (ok: (v: unknown) => void) => ok({ data: [], error: null });
          return (...args: unknown[]) => {
            calls.push({ op, args });
            return op === "maybeSingle" ? Promise.resolve({ data: null, error: null }) : query();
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

  it("quotes the user id in the visibility filter", async () => {
    const sb = fakeSupabase({});
    await supabaseArtifactStore(sb).list({ tenant: "stv-foods", user: 'x,visibility.eq.private"' });
    const or = sb.calls.find((c) => c.op === "or")!;
    expect(or.args[0]).toBe('owner.eq."x,visibility.eq.private\\"",visibility.eq.workspace');
  });
});
