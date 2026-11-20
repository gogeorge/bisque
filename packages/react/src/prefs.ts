import { useCallback, useEffect, useMemo, useState } from "react";
import { z } from "zod";
import { PRODUCT } from "@bisque/core";

/**
 * One user's settings: how their views are arranged, what they pinned, how
 * Bisque's chrome looks for them, their instructions for the assistant, and
 * the host screens they personalised. Each key has a schema; a value is
 * checked when written and again when read, so a hand-edited or stale entry
 * falls back to the default instead of reaching the page. Nothing here is
 * sent to the conductor, except what `assistant` holds, which the composer
 * lists in "What was sent".
 *
 * The default store is this browser's localStorage; hosts pass their own to
 * keep settings with the account.
 */
export interface PreferenceStore {
  get(scope: PreferenceScope, key: string): Promise<unknown>;
  set(scope: PreferenceScope, key: string, value: unknown): Promise<void>;
  subscribe?(listener: () => void): () => void;
}
export type PreferenceScope = { tenant: string; user: string };

const Id = z.string().min(1).max(120);
const ShortText = z.string().max(80);

/** Every preference Bisque reads, by key prefix. `<p>:<name>` keys take a name of up to 80 characters. */
export const PREFERENCES = {
  /** Order, width and folded state of the views in one slot. */
  layout: z
    .object({
      order: z.array(Id).max(200).default([]),
      narrow: z.array(Id).max(200).default([]),
      collapsed: z.array(Id).max(200).default([]),
      pinned: z.array(Id).max(200).default([]),
    })
    .strict(),
  /** How Bisque's own chrome looks for this user. Words, never CSS. */
  display: z
    .object({
      density: z.enum(["comfortable", "compact"]).default("comfortable"),
      text: z.enum(["normal", "large"]).default("normal"),
      motion: z.enum(["full", "reduced"]).default("full"),
      palette: z.enum(["host", "colorblind"]).default("host"),
    })
    .strict(),
  /** What the user tells the assistant about themselves, and prompts they keep. */
  assistant: z
    .object({
      instructions: z.string().max(500).default(""),
      prompts: z.array(z.string().min(1).max(400)).max(20).default([]),
    })
    .strict(),
  /** A host navigation list: entries hidden, their order, and the user's own names for them. */
  nav: z
    .object({
      order: z.array(Id).max(100).default([]),
      hidden: z.array(Id).max(100).default([]),
      names: z.record(Id, ShortText).default({}),
    })
    .strict(),
  /** A host table: columns shown, their order, and the default sort. */
  columns: z
    .object({
      order: z.array(Id).max(100).default([]),
      hidden: z.array(Id).max(100).default([]),
      sort: z
        .object({ column: Id, dir: z.enum(["asc", "desc"]) })
        .strict()
        .optional(),
    })
    .strict(),
  /** Saved filters on a host list, as query conditions the host validates before use. */
  filters: z
    .object({
      saved: z
        .array(z.object({ name: ShortText.min(1), where: z.array(z.unknown()).max(20) }).strict())
        .max(20)
        .default([]),
      active: ShortText.optional(),
    })
    .strict(),
  /** Free-form host defaults (landing page, default period): short strings, numbers or booleans by name. */
  defaults: z.record(z.string().min(1).max(40), z.union([z.string().max(120), z.number().finite(), z.boolean()])),
} as const;
export type PreferenceKind = keyof typeof PREFERENCES;
export type Preference<K extends PreferenceKind> = z.output<(typeof PREFERENCES)[K]>;

const KEY = /^([a-z]+)(?::([\w.\-/]{1,80}))?$/;

/** The schema for a key such as `layout:month.below-table`, or undefined for keys Bisque does not know. */
export function preferenceSchema(key: string): z.ZodType | undefined {
  const m = KEY.exec(key);
  return m && Object.hasOwn(PREFERENCES, m[1]) ? PREFERENCES[m[1] as PreferenceKind] : undefined;
}

/** The stored value checked against its schema, or the schema's defaults when it is missing or does not fit. */
export function readPreference<K extends PreferenceKind>(kind: K, raw: unknown): Preference<K> {
  const schema = PREFERENCES[kind] as unknown as z.ZodType<Preference<K>>;
  const ok = schema.safeParse(raw ?? {});
  return ok.success ? ok.data : (schema.parse({}) as Preference<K>);
}

export function memoryPreferenceStore(): PreferenceStore {
  const data = new Map<string, unknown>();
  const subs = new Set<() => void>();
  return {
    get: async (s, k) => data.get(`${s.tenant}\u0000${s.user}\u0000${k}`),
    async set(s, k, v) {
      const schema = preferenceSchema(k);
      if (!schema) throw new Error(`unknown preference ${k}`);
      data.set(`${s.tenant}\u0000${s.user}\u0000${k}`, schema.parse(v));
      for (const f of subs) f();
    },
    subscribe(f) {
      subs.add(f);
      return () => void subs.delete(f);
    },
  };
}

/** This browser only, per tenant and user. Storage that is full or blocked keeps settings for the session. */
export function localStoragePreferenceStore(prefix = `${PRODUCT.slug}.prefs`): PreferenceStore {
  const mem = memoryPreferenceStore();
  const full = (s: PreferenceScope, k: string) => `${prefix}.${s.tenant}.${s.user}.${k}`;
  return {
    async get(s, k) {
      try {
        const raw = globalThis.localStorage?.getItem(full(s, k));
        if (raw != null) return JSON.parse(raw);
      } catch {
        // Unreadable entry: the schema default applies.
      }
      return mem.get(s, k);
    },
    async set(s, k, v) {
      await mem.set(s, k, v);
      try {
        globalThis.localStorage?.setItem(full(s, k), JSON.stringify(await mem.get(s, k)));
      } catch {
        // Full or blocked: kept in memory for this session.
      }
    },
    subscribe: mem.subscribe,
  };
}

const queues = new WeakMap<PreferenceStore, Map<string, Promise<void>>>();

/** Runs `job` after every earlier job for the same store and key has settled. */
function queued(store: PreferenceStore, key: string, job: () => Promise<void>): Promise<void> {
  let m = queues.get(store);
  if (!m) queues.set(store, (m = new Map()));
  const run = (m.get(key) ?? Promise.resolve()).catch(() => {}).then(job);
  m.set(key, run);
  return run.finally(() => {
    if (m.get(key) === run) m.delete(key);
  });
}

/** Reads a preference, re-reading whenever the store changes; `set` validates before it writes. */
export function usePreferenceIn<K extends PreferenceKind>(
  store: PreferenceStore,
  scope: PreferenceScope,
  kind: K,
  name?: string,
): [Preference<K>, (next: Preference<K> | ((cur: Preference<K>) => Preference<K>)) => Promise<void>] {
  const key = name ? `${kind}:${name}` : kind;
  // Callers pass a fresh scope object each render; it is the same scope while tenant and user are.
  const { tenant, user } = scope;
  const sc = useMemo(() => ({ tenant, user }), [tenant, user]);
  const [value, setValue] = useState<Preference<K>>(() => readPreference(kind, undefined));
  const [version, setVersion] = useState(0);
  useEffect(() => store.subscribe?.(() => setVersion((v) => v + 1)), [store]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: version is the signal to read again.
  useEffect(() => {
    let live = true;
    store.get(sc, key).then((raw) => live && setValue(readPreference(kind, raw)));
    return () => void (live = false);
  }, [store, sc, key, kind, version]);
  const set = useCallback(
    (next: Preference<K> | ((cur: Preference<K>) => Preference<K>)) =>
      // One write after another per store and key: two quick changes must not both start from the old value.
      queued(store, `${sc.tenant}\u0000${sc.user}\u0000${key}`, async () => {
        const cur = readPreference(kind, await store.get(sc, key));
        const v = typeof next === "function" ? (next as (c: Preference<K>) => Preference<K>)(cur) : next;
        setValue(readPreference(kind, v));
        await store.set(sc, key, v);
      }),
    [store, sc, key, kind],
  );
  return [value, set];
}
