import { useSyncExternalStore } from "react";
import type { Identity } from "@bisque/core";
import { memoryExecutor } from "@bisque/ir";
import { localStorageArtifactStore, httpConductorClient } from "@bisque/react";
import { createActions, createHostState, derivedResources, seedStore, DEMO_TODAY, type Store } from "@bisque/fixture-4caster";
import { recordingFetch, recordIntents, recordStore } from "./inspector/bus";

/**
 * Stand-ins for 4caster's DataProvider (the whole working set in the
 * browser, kept current by Realtime) and its write functions in
 * src/lib/actions.ts. Native forms and Bisque intents call the same ones.
 */
export const host = createHostState(seedStore({ today: DEMO_TODAY }));
export const actions = createActions(host);
export const executor = memoryExecutor(host.get, derivedResources, { subscribe: host.subscribe });
/** Every resource's rows, derived ones included: what the inspector's custody scan checks against. */
export const allRecords = () => {
  const s = host.get();
  return { ...s, ...Object.fromEntries(Object.entries(derivedResources).map(([name, derive]) => [name, derive(s)])) };
};
/** The same handlers, recorded by the inspector: what Bisque artifacts are given. */
export const bisqueIntents = recordIntents(actions);
export const ARTIFACTS_KEY = "bisque.demo.artifacts";
export const artifactStore = recordStore(localStorageArtifactStore(ARTIFACTS_KEY));
/** A conductor client with its own token cache; make a new one when the signed-in user changes. */
export const makeConductor = () => httpConductorClient({ url: __CONDUCTOR_URL__, tokenUrl: "/api/bisque/token", fetch: recordingFetch() });
export const conductor = makeConductor();

/** Demo sign-in: a cookie the dev server's token route reads. */
export const USERS: Record<string, Identity> = {
  ana: { tenant: "stv-foods", user: "ana", role: "member", locale: "en", name: "Ana" },
  mihai: { tenant: "stv-foods", user: "mihai", role: "admin", locale: "ro", name: "Mihai" },
};

export function readUser(): string {
  const u = /(?:^|;\s*)demo_user=(\w+)/.exec(document.cookie)?.[1];
  return u && USERS[u] ? u : "ana";
}

export function signInAs(user: string) {
  // biome-ignore lint/suspicious/noDocumentCookie: the demo's sign-in is this cookie, which the token route reads.
  document.cookie = `demo_user=${user}; path=/; samesite=lax`;
}

export function useHost(): Store {
  return useSyncExternalStore(host.subscribe, host.get);
}

export const MONTHS = ["2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01"];
