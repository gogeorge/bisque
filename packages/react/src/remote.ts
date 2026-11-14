import { canonicalJson } from "@bisque/core";
import type { Executor, IR, QueryResult } from "@bisque/ir";

export type RemoteTransport = {
  /** Runs one query on the host's server (see `serveQuery` in @bisque/ir). The manifest never travels. */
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
      // The full canonical text, not a hash of it, as in memoryExecutor: a collision would serve another query's rows.
      const key = canonicalJson({ ir, params, today: ro.today ?? null });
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

/**
 * The transport for a query route on the host's own origin, such as
 * `createQueryRoute` from @bisque/next/query: POST runs a query, GET
 * `?resource=&field=` reads shared values. Cookies go along, so the route
 * reads the user's session the way the rest of the host's API does.
 */
export function httpQueryTransport(url: string, opts: { fetch?: typeof fetch; headers?: Record<string, string> } = {}): RemoteTransport {
  const f = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const call = async <T>(input: string, init: RequestInit): Promise<T> => {
    const res = await f(input, { credentials: "same-origin", ...init, headers: { ...opts.headers, ...init.headers } });
    const body = await res.json().catch(() => null);
    if (!res.ok)
      throw new Error(
        body?.problems?.length
          ? `${body.error}: ${body.problems.map((p: { message: string }) => p.message).join("; ")}`
          : (body?.error ?? `the query route answered ${res.status}`),
      );
    return body as T;
  };
  return {
    query: (req) => call<QueryResult>(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req) }),
    distinct: (resource, field) => call<string[]>(`${url}${url.includes("?") ? "&" : "?"}${new URLSearchParams({ resource, field })}`, { method: "GET" }),
  };
}
