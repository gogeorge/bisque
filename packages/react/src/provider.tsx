import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Identity, IntentHandler, NavigationHandler } from "@bisque/core";
import { contractHash, sharedFieldKeys, toManifest, type Contract, type ContractManifest, type SharedValues } from "@bisque/contract";
import type { Executor } from "@bisque/ir";
import type { Artifact, Draft } from "@bisque/spec";
import type { ConductorClient } from "./client";
import { createIntentRunner, createNavigator, type ConfirmRequest, type IntentOutcome } from "./intents";
import { RevisionConflict, type ArtifactStore } from "./store";
import { safePalette, themeVars } from "./theme";
import { ConfirmDialog, Toasts, type Toast } from "./chrome";
import { Composer } from "./composer";
import { STYLES } from "./styles";
import { t } from "./i18n";

export type ComposerTarget = { slot?: string; context: Record<string, unknown>; artifact?: Artifact; prompt?: string };

export type BisqueProviderProps = {
  config: Contract;
  executor: Executor;
  store: ArtifactStore;
  /** Absent: rendering works, authoring is off (issue I10: only authoring depends on Bisque). */
  conductor?: ConductorClient;
  intents?: Record<string, IntentHandler>;
  navigation?: Record<string, NavigationHandler>;
  identity: Identity | (() => Identity);
  /** Values for the contract's theme tokens. */
  theme?: Record<string, string>;
  palette?: string[];
  /** Today's date for `{today: n}`; defaults to the real date. */
  today?: string;
  /** Page path sent with prompts (defaults to location.pathname). */
  page?: string;
  children: ReactNode;
};

type Ctx = {
  config: Contract;
  manifest: ContractManifest;
  hash: string | null;
  identity: () => Identity;
  locale: string;
  executor: Executor;
  store: ArtifactStore;
  conductor?: ConductorClient;
  palette: string[];
  today?: string;
  page?: string;
  /** Bumps whenever host data changes; queries re-run (issue I9). */
  dataVersion: number;
  /** Bumps whenever artifacts change; slots re-list. */
  artifactsVersion: number;
  runIntent: (req: { artifactId: string | null; acts: string[]; intent: string; calls: Record<string, unknown>[]; artifactTitle?: string }) => Promise<IntentOutcome>;
  navigate: (name: string, args: Record<string, unknown>) => boolean;
  openComposer: (target: ComposerTarget) => void;
  toast: (text: string, undo?: () => void | Promise<void>) => void;
  sharedValues: () => Promise<SharedValues>;
  apply: (draft: Draft, opts: { artifact?: Artifact; history?: Artifact["history"] }) => Promise<Artifact>;
  revert: (a: Artifact) => Promise<void>;
  setVisibility: (a: Artifact, v: Artifact["visibility"]) => Promise<void>;
  remove: (a: Artifact) => Promise<void>;
  hide: (a: Artifact) => Promise<void>;
  refresh: () => void;
};

const BisqueContext = createContext<Ctx | null>(null);

export function useBisque(): Ctx {
  const c = useContext(BisqueContext);
  if (!c) throw new Error("Bisque components must be inside <BisqueProvider>");
  return c;
}

let idSeq = 0;
const newId = () => `a_${Date.now().toString(36)}${(++idSeq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function BisqueProvider(p: BisqueProviderProps) {
  const manifest = useMemo(() => toManifest(p.config), [p.config]);
  const identityRef = useRef(p.identity);
  identityRef.current = p.identity;
  const identity = useCallback(() => (typeof identityRef.current === "function" ? identityRef.current() : identityRef.current), []);
  const locale = identity().locale;
  const [hash, setHash] = useState<string | null>(null);
  const [dataVersion, setDataVersion] = useState(0);
  const [artifactsVersion, setArtifactsVersion] = useState(0);
  const [composer, setComposer] = useState<ComposerTarget | null>(null);
  // A queue, so a second confirm waits its turn instead of replacing (and stranding) the first.
  const [confirms, setConfirms] = useState<{ id: number; req: ConfirmRequest; resolve: (ok: boolean) => void }[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);

  useEffect(() => {
    let live = true;
    contractHash(manifest).then((h) => live && setHash(h));
    return () => void (live = false);
  }, [manifest]);
  useEffect(() => p.executor.subscribe?.(() => setDataVersion((v) => v + 1)), [p.executor]);
  useEffect(() => p.store.subscribe?.(() => setArtifactsVersion((v) => v + 1)), [p.store]);

  const toast = useCallback((text: string, undo?: () => void | Promise<void>) => {
    const id = ++idSeq;
    setToasts((ts) => [...ts, { id, text, undo }]);
    setTimeout(() => setToasts((ts) => ts.filter((x) => x.id !== id)), 7000);
  }, []);

  const handlersRef = useRef(p.intents ?? {});
  handlersRef.current = p.intents ?? {};
  const runIntent = useMemo(() => {
    const run = createIntentRunner({
      contract: p.config,
      manifest,
      handlers: new Proxy({}, { get: (_, k: string) => handlersRef.current[k] }) as Record<string, IntentHandler>,
      identity,
      confirm: (req) => new Promise<boolean>((resolve) => setConfirms((q) => [...q, { id: ++idSeq, req, resolve }])),
      flag: (_, message) => toast(`⚠ ${t(identity().locale, "undeclared")}: ${message}`),
    });
    return async (req: Parameters<typeof run>[0]) => {
      const out = await run(req);
      const policy = p.config.intents[req.intent]?.policy;
      if (out.ok && policy !== "silent") {
        const n = req.calls.length;
        const label = p.config.intents[req.intent]?.label;
        const name = typeof label === "string" ? label : label?.[identity().locale] ?? label?.[manifest.defaultLocale] ?? req.intent;
        toast(`${name}${n > 1 ? ` × ${n}` : ""} ✓`, out.undo);
      } else if (!out.ok && out.error !== "cancelled") toast(out.message, out.undo);
      return out;
    };
  }, [p.config, manifest, identity, toast]);

  const navRef = useRef(p.navigation ?? {});
  navRef.current = p.navigation ?? {};
  const navigate = useMemo(() => createNavigator(p.config, new Proxy({}, { get: (_, k: string) => navRef.current[k] }) as Record<string, NavigationHandler>), [p.config]);

  const sharedCache = useRef<{ version: unknown; values: SharedValues } | null>(null);
  const sharedValues = useCallback(async () => {
    const v = p.executor.version();
    const hit = sharedCache.current;
    if (hit && hit.version === v) return hit.values;
    const values: SharedValues = {};
    // Only fields the host marks `values: "share"` (P1 exception a).
    for (const key of sharedFieldKeys(manifest)) {
      const [r, f] = key.split(".");
      values[key] = await p.executor.distinct(r, f);
    }
    sharedCache.current = { version: v, values };
    return values;
  }, [p.executor, manifest]);

  const refresh = useCallback(() => setArtifactsVersion((v) => v + 1), []);

  const apply = useCallback(async (draft: Draft, opts: { artifact?: Artifact; history?: Artifact["history"] }) => {
    const id = identity();
    const at = new Date().toISOString();
    const base = opts.artifact;
    const a: Artifact = base
      ? { ...base, draft, status: "live", updatedAt: at, updatedBy: id.user, contractVersion: manifest.version, history: opts.history ?? base.history }
      : { id: newId(), rev: 0, tenant: id.tenant, owner: id.user, ownerName: id.name, visibility: "private", status: "live", draft, contractVersion: manifest.version, format: 1, createdAt: at, updatedAt: at, updatedBy: id.user, history: opts.history };
    try {
      const saved = await p.store.saveRevision(a, base ? base.rev : null);
      refresh();
      return saved;
    } catch (e) {
      if (e instanceof RevisionConflict) throw new Error(t(identity().locale, "conflict"));
      throw e;
    }
  }, [identity, manifest.version, p.store, refresh]);

  /** Undo writes the previous revision forward as a new one; history is never rewritten (P5). */
  const revert = useCallback(async (a: Artifact) => {
    const hist = await p.store.history(a.id);
    const prev = hist.filter((r) => r.rev < a.rev).at(-1);
    if (!prev) {
      await p.store.archive(a.id, identity().user);
    } else {
      // Revisions saved before visibility was recorded keep the current one.
      await p.store.saveRevision({ ...a, draft: prev.draft, visibility: prev.visibility ?? a.visibility, updatedAt: new Date().toISOString(), updatedBy: identity().user }, a.rev);
    }
    refresh();
  }, [p.store, identity, refresh]);

  const setVisibility = useCallback(async (a: Artifact, v: Artifact["visibility"]) => {
    await p.store.saveRevision({ ...a, visibility: v, updatedAt: new Date().toISOString(), updatedBy: identity().user }, a.rev);
    refresh();
  }, [p.store, identity, refresh]);

  const remove = useCallback(async (a: Artifact) => {
    await p.store.archive(a.id, identity().user);
    refresh();
  }, [p.store, identity, refresh]);

  const hide = useCallback(async (a: Artifact) => {
    await p.store.setHidden(a.id, identity().user, true);
    refresh();
  }, [p.store, identity, refresh]);

  // Compared by value: hosts usually write the palette inline, a new array on every render.
  const paletteKey = p.palette?.join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: paletteKey is the palette's value.
  const palette = useMemo(() => safePalette(p.palette), [paletteKey]);

  // Memoized so re-rendering the provider (a toast, a confirm, a parent's state) leaves slots and artifacts alone.
  const ctx = useMemo<Ctx>(() => ({
    config: p.config, manifest, hash, identity, locale, executor: p.executor, store: p.store, conductor: p.conductor,
    palette, today: p.today, page: p.page, dataVersion, artifactsVersion, runIntent, navigate,
    openComposer: setComposer, toast, sharedValues, apply, revert, setVisibility, remove, hide, refresh,
  }), [p.config, manifest, hash, identity, locale, p.executor, p.store, p.conductor, palette, p.today, p.page, dataVersion, artifactsVersion, runIntent, navigate, toast, sharedValues, apply, revert, setVisibility, remove, hide, refresh]);

  return (
    <BisqueContext.Provider value={ctx}>
      <style>{STYLES}</style>
      <div className="bq-root" style={themeVars(manifest, p.theme)}>
        {p.children}
        {composer && <Composer target={composer} onClose={() => setComposer(null)} />}
        {confirms[0] && (
          <ConfirmDialog
            key={confirms[0].id}
            req={confirms[0].req}
            onDone={(ok) => {
              const head = confirms[0];
              head.resolve(ok);
              // Guarded so a double click cannot also dismiss the next request.
              setConfirms((q) => (q[0]?.id === head.id ? q.slice(1) : q));
            }}
          />
        )}
        <Toasts toasts={toasts} onDismiss={(id) => setToasts((ts) => ts.filter((x) => x.id !== id))} />
      </div>
    </BisqueContext.Provider>
  );
}
