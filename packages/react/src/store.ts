import { PRODUCT, type Visibility } from "@bisque/core";
import type { Artifact, ArtifactRevision } from "@bisque/spec";

/**
 * Where artifacts live (decision D1). The v1 default is the host's own
 * database, so the only host values Bisque cloud ever holds are shared
 * fields and conversation text (§3.4, consequence 2). A cloud store can
 * implement the same interface later.
 */
export interface ArtifactStore {
  /**
   * Live and broken artifacts the user can see: their private ones and the
   * workspace's. A store may leave out `history` here (the Supabase one does);
   * `get` returns it, and saving a revision without it keeps the stored one.
   */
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
}

export class RevisionConflict extends Error {
  constructor(readonly current: Artifact | undefined) {
    super("artifact was changed by someone else");
  }
}

type Persist = { load(): { artifacts: Artifact[]; revisions: ArtifactRevision[] } | null; save(s: { artifacts: Artifact[]; revisions: ArtifactRevision[] }): void };

export function memoryArtifactStore(persist?: Persist): ArtifactStore {
  const initial = persist?.load();
  const artifacts = new Map<string, Artifact>((initial?.artifacts ?? []).map((a) => [a.id, a]));
  const revisions: ArtifactRevision[] = initial?.revisions ?? [];
  const subs = new Set<() => void>();
  const changed = () => {
    persist?.save({ artifacts: [...artifacts.values()], revisions });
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
  // Listing leaves out each view's prompt history: a busy slot would otherwise send every conversation on every page view.
  const LISTED = "id,rev,tenant,owner,owner_name,visibility,status,draft,contract_version,format,created_at,updated_at,updated_by,hidden_by,slot,is_head";
  const heads = (columns = "*") => client.from(table).select(columns).eq("is_head", true);
  return {
    async list({ tenant, user, slot }) {
      let q = heads(LISTED)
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
      // A listed artifact comes without its history; a new revision of it keeps the stored one.
      let history = a.history;
      if (history === undefined && expectedRev !== null) {
        const { data, error } = await client.from(table).select("history").eq("id", a.id).eq("is_head", true).maybeSingle();
        if (error) throw error;
        history = (data as { history?: Artifact["history"] } | null)?.history ?? undefined;
      }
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
        history: history ?? null,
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
