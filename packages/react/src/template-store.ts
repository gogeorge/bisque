import { PRODUCT } from "@bisque/core";
import type { TemplateStatus, WorkspaceTemplate } from "@bisque/spec";

/**
 * Where a workspace's templates live: in the host's own database, like its
 * artifacts (D1). A template holds a spec, never data.
 *
 * Who may do what is decided by the provider, and again by the host's
 * database where it can (`bisque init` writes the Supabase policies):
 * anyone in the workspace sees published templates; authors see their own
 * submissions; workspace admins see everything waiting for review and are
 * the only ones who approve, reject or unpublish.
 */
export interface TemplateStore {
  /** The tenant's published templates, the user's own submissions, and for reviewers every pending one. Oldest first. */
  list(q: { tenant: string; user: string; reviewer: boolean }): Promise<WorkspaceTemplate[]>;
  get(id: string): Promise<WorkspaceTemplate | undefined>;
  /** Stores a new submission. Fails if the id is taken. */
  submit(t: WorkspaceTemplate): Promise<WorkspaceTemplate>;
  /**
   * Compare-and-set on status: moves the template from `from` to
   * `change.status`, or fails with {@link TemplateConflict} when someone else
   * moved it first (two admins reviewing the same one).
   */
  setStatus(id: string, from: TemplateStatus, change: TemplateChange): Promise<WorkspaceTemplate>;
  subscribe?(listener: () => void): () => void;
}

export type TemplateChange = { status: TemplateStatus; by: string; at: string; reason?: string };

export class TemplateConflict extends Error {
  constructor(readonly current: WorkspaceTemplate | undefined) {
    super("template was changed by someone else");
  }
}

const visible = (t: WorkspaceTemplate, q: { tenant: string; user: string; reviewer: boolean }) =>
  t.tenant === q.tenant && (t.status === "published" || t.submittedBy === q.user || (q.reviewer && t.status === "pending"));

const applyChange = (t: WorkspaceTemplate, c: TemplateChange): WorkspaceTemplate => ({
  ...t,
  status: c.status,
  reviewedBy: c.by,
  reviewedAt: c.at,
  reason: c.status === "rejected" ? c.reason : undefined,
});

type Persist = { load(): WorkspaceTemplate[] | null; save(all: WorkspaceTemplate[]): void };

export function memoryTemplateStore(persist?: Persist): TemplateStore {
  const all = new Map<string, WorkspaceTemplate>((persist?.load() ?? []).map((t) => [t.id, t]));
  const subs = new Set<() => void>();
  const changed = () => {
    persist?.save([...all.values()]);
    subs.forEach((f) => f());
  };
  return {
    async list(q) {
      return [...all.values()].filter((t) => visible(t, q)).sort((a, b) => a.submittedAt.localeCompare(b.submittedAt));
    },
    async get(id) {
      return all.get(id);
    },
    async submit(t) {
      if (all.has(t.id)) throw new Error(`template ${t.id} already exists`);
      all.set(t.id, structuredClone(t));
      changed();
      return t;
    },
    async setStatus(id, from, change) {
      const cur = all.get(id);
      if (!cur || cur.status !== from) throw new TemplateConflict(cur);
      const next = applyChange(cur, change);
      all.set(id, next);
      changed();
      return next;
    },
    subscribe(f) {
      subs.add(f);
      return () => void subs.delete(f);
    },
  };
}

/** Browser-local store for demos and prototypes. Not shared between users or browsers. */
export function localStorageTemplateStore(key = `${PRODUCT.slug}.templates`): TemplateStore {
  return memoryTemplateStore({
    load() {
      try {
        const raw = globalThis.localStorage?.getItem(key);
        const parsed = raw ? JSON.parse(raw) : null;
        return Array.isArray(parsed) ? parsed : null;
      } catch {
        return null;
      }
    },
    save(all) {
      try {
        globalThis.localStorage?.setItem(key, JSON.stringify(all));
      } catch {
        /* storage full or blocked: templates stay in memory for this session */
      }
    },
  });
}

type SupabaseLike = {
  // biome-ignore lint/suspicious/noExplicitAny: supabase-js's builder types are deep generics this package cannot name without depending on it.
  from(table: string): any;
};

type Row = {
  id: string;
  tenant: string;
  template: WorkspaceTemplate["template"];
  slot: string;
  status: TemplateStatus;
  note: string | null;
  submitted_by: string;
  submitted_by_name: string | null;
  submitted_at: string;
  source_artifact: string | null;
  source_rev: number | null;
  replaces: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  reason: string | null;
};

const toTemplate = (r: Row): WorkspaceTemplate => ({
  id: r.id,
  tenant: r.tenant,
  template: r.template,
  status: r.status,
  note: r.note ?? undefined,
  submittedBy: r.submitted_by,
  submittedByName: r.submitted_by_name ?? undefined,
  submittedAt: r.submitted_at,
  source: r.source_artifact ? { artifact: r.source_artifact, rev: r.source_rev ?? 0 } : undefined,
  replaces: r.replaces ?? undefined,
  reviewedBy: r.reviewed_by ?? undefined,
  reviewedAt: r.reviewed_at ?? undefined,
  reason: r.reason ?? undefined,
});

/**
 * Templates in the host's `bisque_templates` table. The table's policies
 * (from `bisque init`) decide what each user sees and who may review, so
 * `list` asks for everything and gets only what the policies allow.
 */
export function supabaseTemplateStore(client: SupabaseLike, table: string = PRODUCT.templatesTable): TemplateStore {
  return {
    async list({ tenant }) {
      const { data, error } = await client.from(table).select("*").eq("tenant", tenant).order("submitted_at");
      if (error) throw error;
      return (data as Row[]).map(toTemplate);
    },
    async get(id) {
      const { data, error } = await client.from(table).select("*").eq("id", id).maybeSingle();
      if (error) throw error;
      return data ? toTemplate(data as Row) : undefined;
    },
    async submit(t) {
      const row: Row = {
        id: t.id,
        tenant: t.tenant,
        template: t.template,
        slot: t.template.draft.placement.slot,
        status: t.status,
        note: t.note ?? null,
        submitted_by: t.submittedBy,
        submitted_by_name: t.submittedByName ?? null,
        submitted_at: t.submittedAt,
        source_artifact: t.source?.artifact ?? null,
        source_rev: t.source?.rev ?? null,
        replaces: t.replaces ?? null,
        reviewed_by: t.reviewedBy ?? null,
        reviewed_at: t.reviewedAt ?? null,
        reason: t.reason ?? null,
      };
      const { error } = await client.from(table).insert(row);
      if (error) throw error;
      return t;
    },
    async setStatus(id, from, change) {
      const { data, error } = await client
        .from(table)
        .update({ status: change.status, reviewed_by: change.by, reviewed_at: change.at, reason: change.status === "rejected" ? (change.reason ?? null) : null })
        .eq("id", id)
        .eq("status", from)
        .select("*")
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new TemplateConflict(await this.get(id));
      return toTemplate(data as Row);
    },
  };
}
