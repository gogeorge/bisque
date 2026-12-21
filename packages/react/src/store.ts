import { PRODUCT, type Visibility } from "@bisquejs/core";
import type { Artifact, ArtifactRevision } from "@bisquejs/spec";

/**
 * Where artifacts live (decision D1). The v1 default is the host's own
 * database, so the only host values Bisque cloud ever holds are shared
 * fields and conversation text (§3.4, consequence 2). A cloud store can
 * implement the same interface later.
 */
export interface ArtifactStore {
  /** Live and broken artifacts the user can see: their private ones and the workspace's. */
  list(q: { tenant: string; user: string; slot?: string }): Promise<Artifact[]>;
  get(id: string): Promise<Artifact | undefined>;
  history(id: string): Promise<ArtifactRevision[]>;
  /**
   * Writes a new revision. Compare-and-set on `rev` (issue I18): fails with
   * {@link RevisionConflict} unless the stored revision is `expectedRev`
   * (null for a new artifact).
   */
  saveRevision(a: Artifact, expectedRev: number | null): Promise<Artifact>;
  archive(id: string, by: string): Promise<void>;
  setHidden(id: string, user: string, hidden: boolean): Promise<void>;
  subscribe?(listener: () => void): () => void;
  /**
   * A code artifact's memory for one user (`bisque.store` in Bisque Turbo):
   * at most 64 KB of JSON the code keeps between visits. Optional: without
   * these the provider keeps memory in this browser's localStorage.
   */
  getMemory?(id: string, user: string): Promise<Record<string, unknown> | undefined>;
  setMemory?(id: string, user: string, memory: Record<string, unknown>): Promise<void>;
}

export class RevisionConflict extends Error {
  constructor(readonly current: Artifact | undefined) {
    super("artifact was changed by someone else");
  }
}

type Saved = { artifacts: Artifact[]; revisions: ArtifactRevision[]; memory?: Record<string, Record<string, unknown>> };
type Persist = { load(): Saved | null; save(s: Saved): void };

export function memoryArtifactStore(persist?: Persist): ArtifactStore {
  const initial = persist?.load();
  const artifacts = new Map<string, Artifact>((initial?.artifacts ?? []).map((a) => [a.id, a]));
  const revisions: ArtifactRevision[] = initial?.revisions ?? [];
  const memory = new Map<string, Record<string, unknown>>(Object.entries(initial?.memory ?? {}));
  const subs = new Set<() => void>();
  const save = () => persist?.save({ artifacts: [...artifacts.values()], revisions, memory: Object.fromEntries(memory) });
  const changed = () => {
    save();
    subs.forEach((f) => f());
  };
  return {
    async list({ tenant, user, slot }) {
      return [...artifacts.values()]
        .filter((a) => a.tenant === tenant && (a.status === "live" || a.status === "broken"))
        .filter((a) => a.owner === user || a.visibility === "workspace")
        .filter((a) => !slot || a.draft.placement.slot === slot)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    },
    async get(id) {
      return artifacts.get(id);
    },
    async history(id) {
      return revisions.filter((r) => r.id === id).sort((a, b) => a.rev - b.rev);
    },
    async saveRevision(a, expectedRev) {
      const cur = artifacts.get(a.id);
      if ((cur?.rev ?? null) !== expectedRev) throw new RevisionConflict(cur);
      const next = { ...a, rev: (cur?.rev ?? 0) + 1 };
      artifacts.set(a.id, next);
      revisions.push({ id: next.id, rev: next.rev, draft: next.draft, visibility: next.visibility, updatedAt: next.updatedAt, updatedBy: next.updatedBy });
      changed();
      return next;
    },
    async archive(id) {
      const a = artifacts.get(id);
      if (a) artifacts.set(id, { ...a, status: "archived" });
      changed();
    },
    async setHidden(id, user, hidden) {
      const a = artifacts.get(id);
      if (!a) return;
      const set = new Set(a.hiddenBy ?? []);
      if (hidden) set.add(user);
      else set.delete(user);
      artifacts.set(id, { ...a, hiddenBy: [...set] });
      changed();
    },
    subscribe(f) {
      subs.add(f);
      return () => void subs.delete(f);
    },
    async getMemory(id, user) {
      const m = memory.get(`${id}|${user}`);
      return m ? structuredClone(m) : undefined;
    },
    async setMemory(id, user, m) {
      // Memory is per user and does not change the artifact: no revision, no re-list.
      if (Object.keys(m).length) memory.set(`${id}|${user}`, structuredClone(m));
      else memory.delete(`${id}|${user}`);
      save();
    },
  };
}

/** Browser-local store for demos and prototypes. Not shared between users. */
export function localStorageArtifactStore(key = `${PRODUCT.slug}.artifacts`): ArtifactStore {
  return memoryArtifactStore({
    load() {
      try {
        const raw = globalThis.localStorage?.getItem(key);
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    },
    save(s) {
      try {
        globalThis.localStorage?.setItem(key, JSON.stringify(s));
      } catch {
        /* storage full or blocked: artifacts stay in memory for this session */
      }
    },
  });
}

/**
 * Minimal structural type for a Supabase client, so this package does not
 * depend on supabase-js. Rows live in the host's `bisque_artifacts` table
 * under the host's own RLS (see `bisque init` for the migration).
 */
type SupabaseLike = {
  // biome-ignore lint/suspicious/noExplicitAny: supabase-js's builder types are deep generics this package cannot name without depending on it.
  from(table: string): any;
  // biome-ignore lint/suspicious/noExplicitAny: as above.
  rpc(fn: string, args: Record<string, unknown>): any;
};

/** Quotes a value for a PostgREST filter string, so commas or parentheses in it cannot add conditions. */
const pgrstQuote = (v: string) => `"${v.replace(/[\\"]/g, "\\$&")}"`;

type Row = {
  id: string;
  rev: number;
  tenant: string;
  owner: string;
  owner_name: string | null;
  visibility: Visibility;
  status: Artifact["status"];
  draft: Artifact["draft"];
  contract_version: string;
  format: 1;
  created_at: string;
  updated_at: string;
  updated_by: string;
  hidden_by: string[] | null;
  history: Artifact["history"] | null;
  slot: string;
  is_head: boolean;
};

const toArtifact = (r: Row): Artifact => ({
  id: r.id,
  rev: r.rev,
  tenant: r.tenant,
  owner: r.owner,
  ownerName: r.owner_name ?? undefined,
  visibility: r.visibility,
  status: r.status,
  draft: r.draft,
  contractVersion: r.contract_version,
  format: r.format,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  updatedBy: r.updated_by,
  hiddenBy: r.hidden_by ?? [],
  history: r.history ?? undefined,
});

/**
 * One row per revision; `is_head` marks the current one. Saves go through the
 * `<table>_save` function from `bisque init`'s migration, which locks the
 * head, checks the revision, retires the old head and inserts the new one in
 * one transaction, so there is never more or less than one head.
 */
export function supabaseArtifactStore(client: SupabaseLike, table: string = PRODUCT.artifactsTable): ArtifactStore {
  const heads = () => client.from(table).select("*").eq("is_head", true);
  return {
    async list({ tenant, user, slot }) {
      let q = heads()
        .eq("tenant", tenant)
        .in("status", ["live", "broken"])
        .or(`owner.eq.${pgrstQuote(user)},visibility.eq.workspace`);
      if (slot) q = q.eq("slot", slot);
      const { data, error } = await q.order("created_at");
      if (error) throw error;
      return (data as Row[]).map(toArtifact);
    },
    async get(id) {
      const { data, error } = await heads().eq("id", id).maybeSingle();
      if (error) throw error;
      return data ? toArtifact(data as Row) : undefined;
    },
    async history(id) {
      const { data, error } = await client.from(table).select("id,rev,draft,visibility,updated_at,updated_by").eq("id", id).order("rev");
      if (error) throw error;
      return (data as Row[]).map((r) => ({ id: r.id, rev: r.rev, draft: r.draft, visibility: r.visibility, updatedAt: r.updated_at, updatedBy: r.updated_by }));
    },
    async saveRevision(a, expectedRev) {
      // rev and is_head are set by the database function.
      const row: Omit<Row, "rev" | "is_head"> = {
        id: a.id,
        tenant: a.tenant,
        owner: a.owner,
        owner_name: a.ownerName ?? null,
        visibility: a.visibility,
        status: a.status,
        draft: a.draft,
        contract_version: a.contractVersion,
        format: a.format,
        created_at: a.createdAt,
        updated_at: a.updatedAt,
        updated_by: a.updatedBy,
        hidden_by: a.hiddenBy ?? [],
        history: a.history ?? null,
        slot: a.draft.placement.slot,
      };
      const { data, error } = await client.rpc(`${table}_save`, { p_row: row, p_expected_rev: expectedRev });
      // 40001: the head moved since expectedRev. 23505: two first saves of one id raced.
      if (error) throw error.code === "40001" || error.code === "23505" ? new RevisionConflict(await this.get(a.id)) : error;
      return { ...a, rev: data as number };
    },
    async archive(id) {
      const { error } = await client.from(table).update({ status: "archived" }).eq("id", id).eq("is_head", true);
      if (error) throw error;
    },
    async setHidden(id, user, hidden) {
      const cur = await this.get(id);
      if (!cur) return;
      const set = new Set(cur.hiddenBy ?? []);
      if (hidden) set.add(user);
      else set.delete(user);
      const { error } = await client
        .from(table)
        .update({ hidden_by: [...set] })
        .eq("id", id)
        .eq("is_head", true);
      if (error) throw error;
    },
  };
}
