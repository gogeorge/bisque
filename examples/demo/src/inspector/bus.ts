import { useSyncExternalStore } from "react";
import type { IntentHandler, Role } from "@bisque/core";
import type { ArtifactStore } from "@bisque/react";

/**
 * The dev inspector's record of everything Bisque does in this tab: each
 * request that crosses to the conductor (and its answer), the token route,
 * every intent an artifact runs and every artifact save. Demo-only: it wraps
 * the same seams a host already passes to Bisque (fetch, intents, store).
 */
export type Claims = { app: string; tenant: string; sub: string; role: Role; locale?: string; exp: number };

type Base = { id: number; at: number; ms?: number };
export type ConductorEvent = Base & { kind: "conductor"; method: string; path: string; request: unknown; status: number | null; response?: unknown; error?: string; as?: Claims };
export type TokenEvent = Base & { kind: "token"; status: number | null; claims?: Claims; expiresAt?: number; error?: string };
export type IntentEvent = Base & {
  kind: "intent";
  intent: string;
  artifactId: string | null;
  args: unknown;
  status: "running" | "ok" | "failed";
  result?: unknown;
  error?: string;
};
export type ArtifactEvent = Base & { kind: "artifact"; op: "save" | "archive" | "hide" | "unhide"; artifactId: string; rev?: number; title?: string; error?: string };
/** A rating the user gave a composer reply: the host's to keep, never sent to the conductor. */
export type FeedbackEvent = Base & { kind: "feedback"; rating: "up" | "down"; reply: string; prompt: string; proposalId?: string; slot?: string };
export type InspectorEvent = ConductorEvent | TokenEvent | IntentEvent | ArtifactEvent | FeedbackEvent;

const MAX_EVENTS = 300;
let events: InspectorEvent[] = [];
let seq = 0;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((f) => f());

function push<E extends InspectorEvent>(e: Omit<E, "id" | "at">): number {
  const id = ++seq;
  events = [...events, { ...e, id, at: Date.now() } as unknown as InspectorEvent].slice(-MAX_EVENTS);
  notify();
  return id;
}

function patch(id: number, p: Partial<InspectorEvent>) {
  events = events.map((e) => (e.id === id ? ({ ...e, ...p } as InspectorEvent) : e));
  notify();
}

export const inspector = {
  clear() {
    events = [];
    notify();
  },
  subscribe(f: () => void) {
    listeners.add(f);
    return () => void listeners.delete(f);
  },
  events: () => events,
};

/** The demo host's onFeedback: it records the rating where the inspector shows it. */
export function recordFeedback(f: { rating: "up" | "down"; kind: string; prompt: string; proposalId?: string; slot?: string }) {
  push<FeedbackEvent>({ kind: "feedback", rating: f.rating, reply: f.kind, prompt: f.prompt, proposalId: f.proposalId, slot: f.slot });
}

export function useInspectorEvents(): InspectorEvent[] {
  return useSyncExternalStore(inspector.subscribe, inspector.events);
}

const parse = (text: string | null | undefined): unknown => {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

/** Reads (does not verify) a session token's claims, for display. */
export function decodeClaims(token: unknown): Claims | undefined {
  if (typeof token !== "string") return undefined;
  try {
    const p = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(p));
  } catch {
    return undefined;
  }
}

let lastClaims: Claims | undefined;

/** A fetch for `httpConductorClient` that records each call before passing it on. */
export function recordingFetch(inner: typeof fetch = (...a) => fetch(...a)): typeof fetch {
  return async (input, init) => {
    const url = new URL(String(input), location.href);
    const isToken = url.pathname.endsWith("/api/bisque/token");
    const t0 = performance.now();
    const id = isToken
      ? push<TokenEvent>({ kind: "token", status: null })
      : push<ConductorEvent>({ kind: "conductor", method: init?.method ?? "GET", path: url.pathname, request: parse(init?.body as string), status: null, as: lastClaims });
    let res: Response;
    try {
      res = await inner(input, init);
    } catch (e) {
      patch(id, { error: e instanceof Error ? e.message : String(e), ms: performance.now() - t0 });
      throw e;
    }
    const body = parse(await res.clone().text()) as Record<string, unknown> | undefined;
    const ms = performance.now() - t0;
    if (isToken) {
      lastClaims = decodeClaims(body?.token);
      patch(id, { status: res.status, ms, claims: lastClaims, expiresAt: body?.expiresAt as number | undefined });
    } else patch(id, { status: res.status, ms, response: body });
    return res;
  };
}

/** Wraps the host's intent handlers so each call an artifact makes is recorded. */
export function recordIntents<H extends Record<string, IntentHandler>>(handlers: H): H {
  const out: Record<string, IntentHandler> = {};
  for (const [name, h] of Object.entries(handlers)) {
    out[name] = async (args, ctx) => {
      const t0 = performance.now();
      const id = push<IntentEvent>({ kind: "intent", intent: name, artifactId: ctx?.artifactId ?? null, args, status: "running" });
      try {
        const result = await h(args, ctx);
        patch(id, { status: "ok", ms: performance.now() - t0, result });
        return result;
      } catch (e) {
        patch(id, { status: "failed", ms: performance.now() - t0, error: e instanceof Error ? e.message : String(e) });
        throw e;
      }
    };
  }
  return out as H;
}

/** Wraps an artifact store so saves, archives and hides are recorded. */
export function recordStore(store: ArtifactStore): ArtifactStore {
  const run = async <T>(e: Omit<ArtifactEvent, "id" | "at" | "kind">, f: () => Promise<T>, after?: (r: T) => Partial<ArtifactEvent>) => {
    const id = push<ArtifactEvent>({ kind: "artifact", ...e });
    try {
      const r = await f();
      if (after) patch(id, after(r));
      return r;
    } catch (err) {
      patch(id, { error: err instanceof Error ? err.message : String(err) });
      throw err;
    }
  };
  return {
    list: (q) => store.list(q),
    get: (id) => store.get(id),
    history: (id) => store.history(id),
    subscribe: store.subscribe?.bind(store),
    saveRevision: (a, expected) =>
      run(
        { op: "save", artifactId: a.id, title: Object.values(a.draft.body.title ?? {})[0] },
        () => store.saveRevision(a, expected),
        (r) => ({ rev: r.rev }),
      ),
    archive: (id, by) => run({ op: "archive", artifactId: id }, () => store.archive(id, by)),
    setHidden: (id, user, hidden) => run({ op: hidden ? "hide" : "unhide", artifactId: id }, () => store.setHidden(id, user, hidden)),
  };
}
