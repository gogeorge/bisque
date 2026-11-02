import type { Diagnostics, DiagnosticsResponse, ProposeRequest, ProposeResponse } from "@bisque/spec";

/** The composer's view of the conductor. */
export interface ConductorClient {
  propose(req: ProposeRequest): Promise<ProposeResponse>;
  diagnostics(proposalId: string, d: Diagnostics): Promise<DiagnosticsResponse>;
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
  const token = async () => {
    if (cached && cached.expiresAt - 30_000 > Date.now()) return cached.token;
    const r = await f(opts.tokenUrl, { method: "POST", credentials: "same-origin" });
    if (!r.ok) throw new Error(`token route returned ${r.status}`);
    const j = (await r.json()) as { token: string; expiresAt: number };
    cached = j;
    return j.token;
  };
  const post = async <T,>(path: string, body: unknown): Promise<T> => {
    const r = await f(`${opts.url.replace(/\/$/, "")}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${await token()}` },
      body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { type: "error", message: (j as { error?: string }).error ?? `conductor returned ${r.status}`, problems: (j as { problems?: [] }).problems } as T;
    return j as T;
  };
  return {
    propose: (req) => post<ProposeResponse>("/v1/propose", req),
    diagnostics: (id, d) => post<DiagnosticsResponse>(`/v1/proposals/${encodeURIComponent(id)}/diagnostics`, d),
  };
}
