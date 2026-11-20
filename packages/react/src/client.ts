import type { Diagnostics, DiagnosticsResponse, ProposeRequest, ProposeResponse } from "@bisque/spec";

/** The composer's view of the conductor. */
export interface ConductorClient {
  /** `signal` cancels the request (the composer's Stop button). */
  propose(req: ProposeRequest, opts?: { signal?: AbortSignal }): Promise<ProposeResponse>;
  diagnostics(proposalId: string, d: Diagnostics): Promise<DiagnosticsResponse>;
  /** Drops any cached session token. The provider calls it when the signed-in user, tenant or role changes. */
  forget?(): void;
}

export type HttpConductorOptions = {
  /** Conductor base URL, e.g. https://api.bisque.example */
  url: string;
  /** The host's token route (POST, same origin), which returns { token, expiresAt }. */
  tokenUrl: string;
  fetch?: typeof fetch;
};

/**
 * Talks to the conductor over HTTPS with a short-lived session token minted
 * by the host's own server (the secret key never reaches the browser).
 */
export function httpConductorClient(opts: HttpConductorOptions): ConductorClient {
  const f = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  let cached: { token: string; expiresAt: number } | null = null;
  // Calls made while a token is on its way share it, rather than each minting their own.
  let pending: Promise<string> | null = null;
  let generation = 0;
  const token = (): Promise<string> => {
    if (cached && cached.expiresAt - 30_000 > Date.now()) return Promise.resolve(cached.token);
    if (pending) return pending;
    const gen = generation;
    const p = (async () => {
      const r = await f(opts.tokenUrl, { method: "POST", credentials: "same-origin" });
      if (!r.ok) throw new Error(`token route returned ${r.status}`);
      const t = (await r.json()) as { token: string; expiresAt: number };
      // Minted before a forget(): it may be the previous user's, so it serves this call and is not kept.
      if (gen === generation) cached = t;
      return t.token;
    })().finally(() => {
      if (pending === p) pending = null;
    });
    pending = p;
    return p;
  };
  const post = async <T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> => {
    const send = async () =>
      f(`${opts.url.replace(/\/$/, "")}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${await token()}` },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      });
    let r = await send();
    if (r.status === 401) {
      // The cached token looked fine here but not to the conductor (a clock difference, a rotated key). One fresh try.
      cached = null;
      r = await send();
    }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const retry = Number(r.headers.get("retry-after"));
      return {
        type: "error",
        message: (j as { error?: string }).error ?? `conductor returned ${r.status}`,
        problems: (j as { problems?: [] }).problems,
        ...(r.status === 429 && Number.isFinite(retry) && retry > 0 ? { retryAfterSeconds: retry } : {}),
      } as T;
    }
    return j as T;
  };
  return {
    forget() {
      generation++;
      cached = null;
      pending = null;
    },
    propose: (req, o) => post<ProposeResponse>("/v1/propose", req, o?.signal),
    diagnostics: (id, d) => post<DiagnosticsResponse>(`/v1/proposals/${encodeURIComponent(id)}/diagnostics`, d),
  };
}
