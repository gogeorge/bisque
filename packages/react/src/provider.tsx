import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PRODUCT, type Identity, type IntentHandler, type NavigationHandler } from "@bisquejs/core";
import {
  canAutomate,
  canTurbo,
  canWorkspace,
  contractHash,
  FEATURE_IDS,
  resolveFeatures,
  type Feature,
  type FeatureTiers,
  sharedFieldKeys,
  toManifest,
  type Contract,
  type ContractManifest,
  type SharedValues,
} from "@bisquejs/contract";
import type { Executor } from "@bisquejs/ir";
import { mergeTheme, type AnyDraft, type Artifact, type Automation } from "@bisquejs/spec";
import type { ConductorClient } from "./client";
import { createIntentRunner, createNavigator, type ConfirmRequest, type IntentOutcome } from "./intents";
import { RevisionConflict, type ArtifactStore } from "./store";
import { chromeVars, safePalette, themeVars, type ChromeTheme } from "./theme";
import { ConfirmDialog, Toasts, type Toast } from "./chrome";
import { Composer } from "./composer";
import { STYLES } from "./styles";
import { AddonProvider } from "./addons";
import { t } from "./i18n";

// biome-ignore lint/suspicious/noConfusingVoidType: hosts may pass a callback that returns nothing.
export type ThemeApplyResult = void | { ok: true } | { ok: false; message: string };
// biome-ignore lint/suspicious/noConfusingVoidType: hosts may pass a callback that returns nothing.
export type AutomationApplyResult = void | { ok: true; id?: string } | { ok: false; message: string };

/** A saved automation the composer is revising. */
export type AutomationRef = { id: string; automation: Automation };

export type ComposerTarget = {
  slot?: string;
  context: Record<string, unknown>;
  artifact?: Artifact;
  automation?: AutomationRef;
  prompt?: string;
  /** Open with Turbo on (the user asked for code, e.g. "Convert to code"). */
  turbo?: boolean;
};

/**
 * What the host's admins allow of Bisque Turbo, beyond the contract. Every
 * part is optional; the contract's `turbo: false` still turns it all off.
 */
export type TurboPolicy = {
  /** Artifact ids (or `sha256:` hashes of their source) that must not run: a remote off switch. */
  blocked?: string[];
  /** false: add-ons (code that works across the app) do not run. Default true. */
  addons?: boolean;
  /** Most changes (intent calls) one code artifact may make per user per day. */
  writesPerDay?: number;
  /** Asked before a code artifact is shared with the workspace; false keeps it private (an admin approval). */
  approveShare?: (artifact: Artifact) => Promise<boolean> | boolean;
  /** Extra icons for `h("icon")`: name → SVG path data (24×24 viewBox). */
  icons?: Record<string, string>;
};

export type BisqueProviderProps = {
  config: Contract;
  executor: Executor;
  store: ArtifactStore;
  /** Absent: rendering works, authoring is off (issue I10: only authoring depends on Bisque). */
  conductor?: ConductorClient;
  intents?: Record<string, IntentHandler>;
  navigation?: Record<string, NavigationHandler>;
  identity: Identity | (() => Identity);
  /** Current values of the contract's theme tokens. */
  theme?: Record<string, string>;
  /**
   * Colours for Bisque's own chrome. When given, `theme` is used only as the
   * current token values and never becomes CSS; pass `{}` to let the chrome
   * inherit `--bq-*` variables from the host's stylesheet. When absent,
   * `theme` values are applied as `--bq-<token>` (the v1 behaviour).
   */
  chrome?: ChromeTheme;
  /**
   * Turns on theme proposals ("use our company colours"): the host persists
   * the full token set and returns, or returns `{ ok: false, message }` when
   * its own checks (contrast, say) refuse it. Absent: theme requests get the
   * model's explain_limit answer.
   */
  onThemeApply?: (tokens: Record<string, string>) => Promise<ThemeApplyResult> | ThemeApplyResult;
  /** Live preview while a theme proposal is open; called with null when it closes. */
  onThemePreview?: (tokens: Record<string, string> | null) => void;
  /**
   * Turns on automation proposals ("email me when…") for contracts that
   * declare `automations`. The host saves the automation for the signed-in
   * user (replacing `replaces` when the user revised one) and runs it from
   * its own scheduler with `runAutomation`. Absent: such requests get the
   * model's explain_limit answer.
   */
  onAutomationApply?: (automation: Automation, opts: { replaces?: string }) => Promise<AutomationApplyResult> | AutomationApplyResult;
  palette?: string[];
  /** Today's date for `{today: n}`; defaults to the real date. */
  today?: string;
  /** Page path sent with prompts (defaults to location.pathname). */
  page?: string;
  /** Admin limits on Bisque Turbo. */
  turboPolicy?: TurboPolicy;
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
  apply: (draft: AnyDraft, opts: { artifact?: Artifact; history?: Artifact["history"] }) => Promise<Artifact>;
  revert: (a: Artifact) => Promise<void>;
  setVisibility: (a: Artifact, v: Artifact["visibility"]) => Promise<void>;
  remove: (a: Artifact) => Promise<void>;
  hide: (a: Artifact) => Promise<void>;
  refresh: () => void;
  /** Current theme token values (only declared, well-typed ones). */
  theme: Record<string, string>;
  /** Whether the host accepts theme proposals and this role may make them. */
  canTheme: boolean;
  applyTheme: (tokens: Record<string, string>) => Promise<ThemeApplyResult>;
  previewTheme: (tokens: Record<string, string> | null) => void;
  /** Whether the host accepts automation proposals and this role may make them. */
  canAutomate: boolean;
  applyAutomation: (automation: Automation, opts: { replaces?: string }) => Promise<AutomationApplyResult>;
  /** Whether the contract takes code artifacts (Bisque Turbo) and this role may make them. */
  canTurbo: boolean;
  /**
   * Each code feature's tier in this app: `main` (on for everyone), `turbo`
   * (on in chats where the user typed /turbo) or `off`. From the product's
   * FEATURE_TIERS and the contract's `features`.
   */
  features: FeatureTiers;
  /** The features that are off in this app: code that runs is refused them. */
  featuresOff: readonly Feature[];
  /** Several intents under one confirm (`bisque.actAll`). */
  runPlan: (req: { artifactId: string | null; acts: string[]; steps: { intent: string; calls: Record<string, unknown>[] }[]; artifactTitle?: string }) => Promise<IntentOutcome>;
  /** A code artifact's memory for this user (`bisque.store`). */
  memory: { load(artifactId: string): Promise<Record<string, unknown> | undefined>; save(artifactId: string, memory: Record<string, unknown>): void };
  /** Page-context values set by code (`bisque.emit`); they win over the host's until the page changes. */
  emitted: Record<string, unknown>;
  emit: (key: string, value: unknown) => boolean;
  turboPolicy: TurboPolicy;
  /** Counts one change against the policy's writesPerDay; false when the artifact has used its day. */
  spendWrite: (artifactId: string) => boolean;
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
    const report = async (req: Parameters<typeof run>[0]) => {
      const out = await run(req);
      const policy = p.config.intents[req.intent]?.policy;
      if (out.ok && policy !== "silent") {
        const n = req.calls.length;
        const label = p.config.intents[req.intent]?.label;
        const name = typeof label === "string" ? label : (label?.[identity().locale] ?? label?.[manifest.defaultLocale] ?? req.intent);
        toast(`${name}${n > 1 ? ` × ${n}` : ""} ✓`, out.undo);
      } else if (!out.ok && out.error !== "cancelled") toast(out.message, out.undo);
      return out;
    };
    const plan = async (req: Parameters<typeof run.plan>[0]) => {
      const out = await run.plan(req);
      if (out.ok) toast(`${t(identity().locale, "planDone").replace("{n}", String(req.steps.length))} ✓`, out.undo);
      else if (out.error !== "cancelled") toast(out.message, out.undo);
      return out;
    };
    return Object.assign(report, { plan });
  }, [p.config, manifest, identity, toast]);
  const runPlan = runIntent.plan;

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

  const apply = useCallback(
    async (draft: AnyDraft, opts: { artifact?: Artifact; history?: Artifact["history"] }) => {
      const id = identity();
      const at = new Date().toISOString();
      const base = opts.artifact;
      const a: Artifact = base
        ? { ...base, draft, status: "live", updatedAt: at, updatedBy: id.user, contractVersion: manifest.version, history: opts.history ?? base.history }
        : {
            id: newId(),
            rev: 0,
            tenant: id.tenant,
            owner: id.user,
            ownerName: id.name,
            visibility: "private",
            status: "live",
            draft,
            contractVersion: manifest.version,
            format: 1,
            createdAt: at,
            updatedAt: at,
            updatedBy: id.user,
            history: opts.history,
          };
      try {
        const saved = await p.store.saveRevision(a, base ? base.rev : null);
        refresh();
        return saved;
      } catch (e) {
        if (e instanceof RevisionConflict) throw new Error(t(identity().locale, "conflict"));
        throw e;
      }
    },
    [identity, manifest.version, p.store, refresh],
  );

  /** Undo writes the previous revision forward as a new one; history is never rewritten (P5). */
  const revert = useCallback(
    async (a: Artifact) => {
      const hist = await p.store.history(a.id);
      const prev = hist.filter((r) => r.rev < a.rev).at(-1);
      if (!prev) {
        await p.store.archive(a.id, identity().user);
      } else {
        // Revisions saved before visibility was recorded keep the current one.
        await p.store.saveRevision(
          { ...a, draft: prev.draft, visibility: prev.visibility ?? a.visibility, updatedAt: new Date().toISOString(), updatedBy: identity().user },
          a.rev,
        );
      }
      refresh();
    },
    [p.store, identity, refresh],
  );

  const setVisibility = useCallback(
    async (a: Artifact, v: Artifact["visibility"]) => {
      const approve = p.turboPolicy?.approveShare;
      if (v === "workspace" && approve && (a.draft as { kind?: string }).kind === "code" && !(await approve(a))) {
        toast(t(identity().locale, "shareNotApproved"));
        return;
      }
      await p.store.saveRevision({ ...a, visibility: v, updatedAt: new Date().toISOString(), updatedBy: identity().user }, a.rev);
      refresh();
    },
    [p.store, identity, refresh, toast, p.turboPolicy],
  );

  const remove = useCallback(
    async (a: Artifact) => {
      await p.store.archive(a.id, identity().user);
      refresh();
    },
    [p.store, identity, refresh],
  );

  const hide = useCallback(
    async (a: Artifact) => {
      await p.store.setHidden(a.id, identity().user, true);
      refresh();
    },
    [p.store, identity, refresh],
  );

  const themeRef = useRef({ apply: p.onThemeApply, preview: p.onThemePreview });
  themeRef.current = { apply: p.onThemeApply, preview: p.onThemePreview };
  const theme = useMemo(() => mergeTheme(undefined, p.theme ?? {}, manifest), [p.theme, manifest]);
  const canTheme = !!p.onThemeApply && Object.keys(manifest.theme ?? {}).length > 0 && canWorkspace(manifest, identity().role);
  const applyTheme = useCallback(
    async (tokens: Record<string, string>): Promise<ThemeApplyResult> => {
      const f = themeRef.current.apply;
      if (!f) return { ok: false, message: "This app does not let its theme be changed here." };
      try {
        return (await f(mergeTheme(undefined, tokens, manifest))) ?? { ok: true };
      } catch (e) {
        return { ok: false, message: e instanceof Error ? e.message : String(e) };
      }
    },
    [manifest],
  );
  const previewTheme = useCallback((tokens: Record<string, string> | null) => themeRef.current.preview?.(tokens && mergeTheme(undefined, tokens, manifest)), [manifest]);

  const automationRef = useRef(p.onAutomationApply);
  automationRef.current = p.onAutomationApply;
  const canAuto = !!p.onAutomationApply && canAutomate(manifest, identity().role);
  const applyAutomation = useCallback(async (automation: Automation, opts: { replaces?: string }): Promise<AutomationApplyResult> => {
    const f = automationRef.current;
    if (!f) return { ok: false, message: "This app does not take automations here." };
    try {
      return (await f(automation, opts)) ?? { ok: true };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }, []);

  const turbo = canTurbo(manifest);
  const features = useMemo(() => resolveFeatures(manifest), [manifest]);
  const featuresOff = useMemo(() => FEATURE_IDS.filter((f) => features[f] === "off"), [features]);
  const turboPolicy = useMemo(() => p.turboPolicy ?? {}, [p.turboPolicy]);

  // Memory: the store's when it keeps it, else this browser's.
  const memory = useMemo(() => {
    const memKey = (artifactId: string) => {
      const id = identity();
      return `${PRODUCT.slug}.memory.${id.tenant}.${id.user}.${artifactId}`;
    };
    return {
      async load(artifactId: string) {
        if (p.store.getMemory) return p.store.getMemory(artifactId, identity().user);
        try {
          const raw = globalThis.localStorage?.getItem(memKey(artifactId));
          return raw ? (JSON.parse(raw) as Record<string, unknown>) : undefined;
        } catch {
          return undefined;
        }
      },
      save(artifactId: string, m: Record<string, unknown>) {
        if (p.store.setMemory) {
          p.store.setMemory(artifactId, identity().user, m).catch(() => toast(t(identity().locale, "memoryNotSaved")));
          return;
        }
        try {
          if (Object.keys(m).length) globalThis.localStorage?.setItem(memKey(artifactId), JSON.stringify(m));
          else globalThis.localStorage?.removeItem(memKey(artifactId));
        } catch {
          toast(t(identity().locale, "memoryNotSaved"));
        }
      },
    };
  }, [p.store, identity, toast]);

  // The context bus: code sets declared keys, checked against the contract's type for them.
  const [emitted, setEmitted] = useState<Record<string, unknown>>({});
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new page starts from the host's own context.
  useEffect(() => setEmitted({}), [p.page]);
  const emit = useCallback(
    (key: string, value: unknown) => {
      const decl = p.config.context?.[key];
      if (!decl) return false;
      const r = decl.type.safeParse(value);
      if (!r.success) return false;
      setEmitted((e) => ({ ...e, [key]: r.data }));
      return true;
    },
    [p.config],
  );

  const writesRef = useRef(new Map<string, { day: string; n: number }>());
  const spendWrite = useCallback(
    (artifactId: string) => {
      const cap = turboPolicy.writesPerDay;
      if (cap === undefined) return true;
      const day = new Date().toISOString().slice(0, 10);
      const cur = writesRef.current.get(artifactId);
      const n = cur?.day === day ? cur.n : 0;
      if (n >= cap) return false;
      writesRef.current.set(artifactId, { day, n: n + 1 });
      return true;
    },
    [turboPolicy],
  );

  // Compared by value: hosts usually write the palette inline, a new array on every render.
  const paletteKey = p.palette?.join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: paletteKey is the palette's value.
  const palette = useMemo(() => safePalette(p.palette), [paletteKey]);

  // Memoized so re-rendering the provider (a toast, a confirm, a parent's state) leaves slots and artifacts alone.
  const ctx = useMemo<Ctx>(
    () => ({
      config: p.config,
      manifest,
      hash,
      identity,
      locale,
      executor: p.executor,
      store: p.store,
      conductor: p.conductor,
      palette,
      today: p.today,
      page: p.page,
      dataVersion,
      artifactsVersion,
      runIntent,
      navigate,
      openComposer: setComposer,
      toast,
      sharedValues,
      apply,
      revert,
      setVisibility,
      remove,
      hide,
      refresh,
      theme,
      canTheme,
      applyTheme,
      previewTheme,
      canAutomate: canAuto,
      applyAutomation,
      canTurbo: turbo,
      features,
      featuresOff,
      runPlan,
      memory,
      emitted,
      emit,
      turboPolicy,
      spendWrite,
    }),
    [
      p.config,
      manifest,
      hash,
      identity,
      locale,
      p.executor,
      p.store,
      p.conductor,
      palette,
      p.today,
      p.page,
      dataVersion,
      artifactsVersion,
      runIntent,
      navigate,
      toast,
      sharedValues,
      apply,
      revert,
      setVisibility,
      remove,
      hide,
      refresh,
      theme,
      canTheme,
      applyTheme,
      previewTheme,
      canAuto,
      applyAutomation,
      turbo,
      features,
      featuresOff,
      runPlan,
      memory,
      emitted,
      emit,
      turboPolicy,
      spendWrite,
    ],
  );

  return (
    <BisqueContext.Provider value={ctx}>
      <style>{STYLES}</style>
      <div className="bq-root" style={p.chrome ? chromeVars(p.chrome) : themeVars(manifest, p.theme)}>
        <AddonProvider>
          {p.children}
          {composer && <Composer target={composer} onClose={() => setComposer(null)} />}
        </AddonProvider>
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
