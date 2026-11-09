import { ProviderError, type ModelProvider, type ModelRequest, type ModelResponse } from "./model";

/** Rate limits, quota, overload and transient failures: worth trying the next provider. */
export function isRetryable(err: unknown): boolean {
  if (err instanceof ProviderError) return err.status === 401 || err.status === 403 || err.status === 408 || err.status === 429 || err.status >= 500;
  const e = err as { status?: number; message?: string };
  if (typeof e?.status === "number" && (e.status === 429 || e.status >= 500)) return true;
  const m = String(e?.message ?? err).toLowerCase();
  return ["quota", "rate limit", "rate_limit", "resource_exhausted", "overloaded", "too many requests", "unavailable", "timeout", "econnreset", "etimedout", "fetch failed"].some(
    (s) => m.includes(s),
  );
}

/**
 * Tries providers in order and moves on only for errors {@link isRetryable}
 * accepts (a missing key counts, so a chain can list providers a deployment
 * may not have keys for). The response names the provider that answered.
 *
 * One request is never split across providers: a repair turn starts on the
 * first provider again, with the full history, which every provider here can
 * read because blocks are provider-neutral.
 */
export function fallbackProvider(
  providers: ModelProvider[],
  opts: { retryable?: (e: unknown) => boolean; onFallback?: (from: string, to: string, err: unknown) => void } = {},
): ModelProvider {
  if (!providers.length) throw new Error("fallbackProvider needs at least one provider");
  const retryable = opts.retryable ?? isRetryable;
  return {
    name: `fallback(${providers.map((p) => p.name).join(">")})`,
    async complete(req: ModelRequest): Promise<ModelResponse> {
      let last: unknown;
      for (const [i, p] of providers.entries()) {
        try {
          const res = await p.complete(req);
          return { ...res, provider: res.provider ?? p.name };
        } catch (e) {
          last = e;
          const next = providers[i + 1];
          if (!next || !retryable(e)) throw e;
          opts.onFallback?.(p.name, next.name, e);
        }
      }
      throw last;
    },
  };
}
