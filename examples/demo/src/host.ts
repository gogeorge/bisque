import { useSyncExternalStore } from "react";
import type { Identity, IntentHandler } from "@bisque/core";
import { toManifest } from "@bisque/contract";
import { memoryExecutor, type Row } from "@bisque/ir";
import { pauseAutomation, runAutomation, validateAutomation, type Automation, type AutomationAlert, type AutomationMessage, type AutomationState } from "@bisque/spec";
import { localStorageArtifactStore, localStorageTemplateStore, httpConductorClient } from "@bisque/react";
import { contract, createActions, createHostState, derivedResources, seedStore, DEMO_TODAY, type Store } from "@bisque/fixture-4caster";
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
/** The hosted build answers in this page (see inpage.ts); the local build never bundles it. */
const inPage: typeof fetch = async (input, init) => (await import("./inpage")).inPageFetch(input, init);
export const TEMPLATES_KEY = "bisque.demo.templates";
/** Workspace templates: Ana sends one, Mihai (admin) approves it, both can add it. */
export const templateStore = localStorageTemplateStore(TEMPLATES_KEY);
/** A conductor client with its own token cache; make a new one when the signed-in user changes. */
export const makeConductor = () => httpConductorClient({ url: __CONDUCTOR_URL__, tokenUrl: "/api/bisque/token", fetch: recordingFetch(__IN_PAGE__ ? inPage : undefined) });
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

// ── Automations ───────────────────────────────────────────────────────────
// 4caster would keep these in a table and run them from a cron on its
// server. The demo keeps them in localStorage and runs them in the browser
// when you press Run now; the inbox stands in for email.

export const AUTOMATIONS_KEY = "bisque.demo.automations";
export const INBOX_KEY = "bisque.demo.inbox";

export type SavedAutomation = { id: string; owner: string; automation: Automation; createdAt: string; state: AutomationState };
export type InboxItem = { id: string; at: string; to: string; message?: AutomationMessage; alert?: AutomationAlert };

const read = <T>(key: string): T[] => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "[]") as T[];
  } catch {
    return [];
  }
};
const listeners = new Set<() => void>();
const write = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode: the demo still runs, it just forgets on reload.
  }
  snapshot = null;
  for (const f of listeners) f();
};
let snapshot: { automations: SavedAutomation[]; inbox: InboxItem[] } | null = null;
const getAutomations = () => (snapshot ??= { automations: read<SavedAutomation>(AUTOMATIONS_KEY), inbox: read<InboxItem>(INBOX_KEY) });

const subscribeAutomations = (f: () => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};

export function useAutomations() {
  return useSyncExternalStore(subscribeAutomations, getAutomations);
}

const manifest = toManifest(contract);

/** The provider's onAutomationApply: the host's own save, re-validated with the user's role. */
export async function saveAutomation(user: Identity, automation: Automation, replaces?: string): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
  const v = validateAutomation(automation, manifest, { role: user.role });
  if (!v.ok || !v.automation) return { ok: false, message: v.problems.map((p) => p.message).join("; ") };
  const all = getAutomations().automations;
  const old = replaces ? all.find((a) => a.id === replaces && a.owner === user.user) : undefined;
  if (old) {
    write(
      AUTOMATIONS_KEY,
      all.map((a) => (a === old ? { ...a, automation: v.automation as Automation } : a)),
    );
    return { ok: true, id: old.id };
  }
  if (all.filter((a) => a.owner === user.user).length >= (manifest.automations?.maxPerUser ?? 20)) return { ok: false, message: "You have the most automations this demo allows." };
  const id = `a_${Date.now().toString(36)}`;
  write(AUTOMATIONS_KEY, [...all, { id, owner: user.user, automation: v.automation, createdAt: new Date().toISOString(), state: {} }]);
  return { ok: true, id };
}

/** The owner pauses or resumes a rule: only its state changes, as the host's own settings page would do. */
export function setAutomationPaused(id: string, paused: boolean) {
  write(
    AUTOMATIONS_KEY,
    getAutomations().automations.map((a) => (a.id === id ? { ...a, state: pauseAutomation(a.state, paused) } : a)),
  );
}

export function deleteAutomation(id: string) {
  write(
    AUTOMATIONS_KEY,
    getAutomations().automations.filter((a) => a.id !== id),
  );
}

export function clearInbox() {
  write(INBOX_KEY, []);
}

/** One run, as the host's scheduler would do it, for the owner. */
export async function runAutomationNow(id: string, user: Identity): Promise<AutomationState> {
  const saved = getAutomations().automations.find((a) => a.id === id && a.owner === user.user);
  if (!saved) throw new Error("No such automation.");
  const deliver = (item: Omit<InboxItem, "id" | "at" | "to">) =>
    write(
      INBOX_KEY,
      [{ id: `m_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, at: new Date().toISOString(), to: user.user, ...item }, ...getAutomations().inbox].slice(
        0,
        50,
      ),
    );
  const records = allRecords() as unknown as Record<string, Row[]>;
  const out = await runAutomation(
    { id, role: user.role, automation: saved.automation, createdAt: saved.createdAt, state: saved.state },
    {
      manifest,
      force: true,
      now: new Date(`${DEMO_TODAY}T07:00:00Z`),
      load: async (r) => records[r] ?? [],
      notify: async (message) => deliver({ message }),
      act: async (intent, args) => {
        const handler = (bisqueIntents as Record<string, IntentHandler>)[intent];
        if (!handler) return { ok: false, message: `no handler for ${intent}` };
        try {
          await handler(args, { identity: user, artifactId: id });
          return { ok: true };
        } catch (e) {
          return { ok: false, message: e instanceof Error ? e.message : String(e) };
        }
      },
    },
  );
  if (out.alert) deliver({ alert: out.alert });
  write(
    AUTOMATIONS_KEY,
    getAutomations().automations.map((a) => (a.id === id ? { ...a, state: out.state } : a)),
  );
  return out.state;
}
