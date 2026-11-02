import { useSyncExternalStore } from "react";
import { memoryExecutor } from "@bisque/ir";
import { localStorageArtifactStore, httpConductorClient } from "@bisque/react";
import { createActions, createHostState, derivedResources, seedStore, DEMO_TODAY, type Store } from "@bisque/fixture-4caster";

/**
 * Stand-ins for 4caster's DataProvider (the whole working set in the
 * browser, kept current by Realtime) and its write functions in
 * src/lib/actions.ts. Native forms and Bisque intents call the same ones.
 */
export const host = createHostState(seedStore({ today: DEMO_TODAY }));
export const actions = createActions(host);
export const executor = memoryExecutor(host.get, derivedResources, { subscribe: host.subscribe });
export const artifactStore = localStorageArtifactStore("bisque.demo.artifacts");
export const conductor = httpConductorClient({ url: __CONDUCTOR_URL__, tokenUrl: "/api/bisque/token" });

export function useHost(): Store {
  return useSyncExternalStore(host.subscribe, host.get);
}

export const MONTHS = ["2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01"];
