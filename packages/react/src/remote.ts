import { canonicalJson, fnv1a } from "@crasi/bisque-core";
import type { Executor, IR, QueryResult } from "@crasi/bisque-ir";

export type RemoteTransport = {
  /** Runs one query on the host's server (see `serveQuery` in @crasi/bisque-ir). The manifest never travels. */
  query(req: { ir: IR; params?: Record<string, unknown>; today?: string }): Promise<QueryResult>;
  /** Distinct values of a shared field (see `serveDistinct`). */
  distinct?(resource: string, field: string): Promise<string[]>;
};

export type RemoteExecutor = Executor & {
  /** Drops every cached result and re-runs mounted queries, e.g. after a write or a refresh. */
  invalidate(): void;
};

/**
 * An executor for hosts whose data lives on their server. Results are
 * cached per (query, params, today) until {@link RemoteExecutor.invalidate};
 * identical queries in flight share one request.
 */
export function remoteExecutor(t: RemoteTransport, opts: { maxEntries?: number } = {}): RemoteExecutor {
  const max = opts.maxEntries ?? 200;
  let version = 0;
  let cache = new Map<string, Promise<QueryResult>>();
  const listeners = new Set<() => void>();
  return {
    run(ir, ro) {
      const params = ro.params ?? {};
      const key = fnv1a(canonicalJson({ ir, params, today: ro.today ?? null }));
      const hit = cache.get(key);
      if (hit) return hit;
      if (cache.size >= max) cache = new Map();
      const p = t.query({ ir, params, ...(ro.today ? { today: ro.today } : {}) });
      cache.set(key, p);
      // A failed request must not stay cached.
      p.catch(() => cache.get(key) === p && cache.delete(key));
      return p;
    },
    async distinct(resource, field) {
      return t.distinct ? t.distinct(resource, field) : [];
    },
    version: () => version,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    invalidate() {
      version++;
      cache = new Map();
      listeners.forEach((f) => f());
    },
  };
}
