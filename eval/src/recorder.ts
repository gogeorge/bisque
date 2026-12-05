import type { ModelProvider, ModelRequest, ModelResponse } from "@crasi/bisque-conductor";

export type Traffic = { channel: "conductor" | "model.request" | "model.response"; url?: string; body: string; at: number };

/**
 * Records every byte that leaves the host for Bisque (the composer's fetch)
 * and every byte the conductor sends to and receives from the model. H3 is
 * measured over both.
 */
export class TrafficRecorder {
  readonly log: Traffic[] = [];

  fetch(inner: typeof fetch): typeof fetch {
    return (async (url: RequestInfo | URL, init?: RequestInit) => {
      this.log.push({ channel: "conductor", url: String(url), body: typeof init?.body === "string" ? init.body : "", at: Date.now() });
      return inner(url, init);
    }) as typeof fetch;
  }

  provider(inner: ModelProvider): ModelProvider {
    const log = this.log;
    return {
      name: inner.name,
      async complete(req: ModelRequest): Promise<ModelResponse> {
        log.push({ channel: "model.request", body: JSON.stringify(req), at: Date.now() });
        const res = await inner.complete(req);
        log.push({ channel: "model.response", body: JSON.stringify(res), at: Date.now() });
        return res;
      },
    };
  }

  bodies(): { channel: string; body: string }[] {
    return this.log.map((t) => ({ channel: t.url ? `${t.channel} ${new URL(t.url, "http://x").pathname}` : t.channel, body: t.body }));
  }
}
