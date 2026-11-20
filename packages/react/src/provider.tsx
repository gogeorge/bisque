import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { own, type Identity, type IntentHandler, type NavigationHandler } from "@bisque/core";
import { canAutomate, canWorkspace, contractHash, sharedFieldKeys, toManifest, type Contract, type ContractManifest, type SharedValues } from "@bisque/contract";
import type { Executor } from "@bisque/ir";
import { localize, mergeTheme, validateDraft, type Artifact, type Automation, type Draft } from "@bisque/spec";
import type { ConductorClient } from "./client";
import { createIntentRunner, createNavigator, type ConfirmRequest, type IntentOutcome } from "./intents";
import { RevisionConflict, type ArtifactStore } from "./store";
import { chromeVars, safePalette, themeVars, type ChromeTheme } from "./theme";
import { ConfirmDialog, Toasts, type Toast } from "./chrome";
import { localStoragePreferenceStore, type PreferenceKind, type PreferenceStore, usePreferenceIn } from "./prefs";
import { Composer } from "./composer";
import type { TemplateStore } from "./template-store";
import { useTemplateActions, type TemplateActions, type TemplateEvent } from "./template-actions";
import { STYLES } from "./styles";
import { t } from "./i18n";

// biome-ignore lint/suspicious/noConfusingVoidType: hosts may pass a callback that returns nothing.
export type ThemeApplyResult = void | { ok: true } | { ok: false; message: string };
// biome-ignore lint/suspicious/noConfusingVoidType: hosts may pass a callback that returns nothing.
export type AutomationApplyResult = void | { ok: true; id?: string } | { ok: false; message: string };

/** A saved automation the composer is revising. */
export type AutomationRef = { id: string; automation: Automation };

/** A rating the user gave one composer reply. */
export type ComposerFeedback = {
  rating: "up" | "down";
  kind: "proposal" | "theme" | "automation" | "answer";
  /** The prompt that produced the reply, as the user typed it. */
  prompt: string;
  /** For proposals: the conductor's id, which its usage log also records. */
  proposalId?: string;
  slot?: string;
};

export type ComposerTarget = { slot?: string; context: Record<string, unknown>; artifact?: Artifact; automation?: AutomationRef; prompt?: string };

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
  /**
   * Shows 👍/👎 on the composer's answers and proposals. What the host gets is
   * the user's own rating and prompt, for its own records: nothing of it goes
   * to the conductor. Absent: no rating buttons.
   */
  onFeedback?: (f: ComposerFeedback) => void;
  /** Terms the workspace's admins defined, sent with prompts on top of the contract's glossary. */
  glossary?: Record<string, string>;
  /** Lets workspace admins edit `glossary` in the composer's settings; the host saves it for the workspace. */
  onGlossaryChange?: (glossary: Record<string, string>) => Promise<ThemeApplyResult> | ThemeApplyResult;
  /**
   * Turns on workspace templates: members offer their views, workspace admins
   * approve them, and everyone adds approved ones from the gallery. Absent:
   * no Publish as template, no gallery.
   */
  templates?: TemplateStore;
  /** Each submission, decision and withdrawal, so the host can tell the admins or the author in its own way. */
  onTemplateEvent?: (e: TemplateEvent) => void;
  /** Where each user's settings live (arrangement, display, assistant, personalised host screens). Default: this browser. */
  preferences?: PreferenceStore;
  palette?: string[];
  /** Today's date for `{today: n}`; defaults to the real date. */
  today?: string;
  /** Page path sent with prompts (defaults to location.pathname). */
  page?: string;
  children: ReactNode;
};

type Ctx = TemplateActions & {
  templates?: TemplateStore;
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
  /** The user renames their own view, without the model. Refused (with a toast) unless the result passes validation. */
  rename: (a: Artifact, title: string) => Promise<boolean>;
  /** Brings back an earlier revision's content and visibility as a new revision (history is never rewritten). Owner only. */
  restore: (a: Artifact, rev: number) => Promise<boolean>;
  /** A private copy for the current user, validated with their own role; another owner's prompts stay behind. */
  duplicate: (a: Artifact) => Promise<Artifact | null>;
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
  /** The host's feedback callback, when it takes ratings. */
  feedback?: (f: ComposerFeedback) => void;
  preferences: PreferenceStore;
  glossary: Record<string, string>;
  /** Whether this user may change the workspace glossary here. */
  canEditGlossary: boolean;
  saveGlossary: (g: Record<string, string>) => Promise<ThemeApplyResult>;
};

const BisqueContext = createContext<Ctx | null>(null);

/** One of the signed-in user's preferences, and a setter that validates before saving. */
export function usePreference<K extends PreferenceKind>(kind: K, name?: string) {
  const b = useBisque();
  const { tenant, user } = b.identity();
  return usePreferenceIn(b.preferences, { tenant, user }, kind, name);
}

/** Okabe and Ito's eight colours, told apart with the common kinds of colour blindness. */
export const COLORBLIND_PALETTE = ["#0072B2", "#E69F00", "#009E73", "#CC79A7", "#56B4E9", "#D55E00", "#F0E442", "#000000"];

/** At most 30 terms of up to 40 characters, each defined in up to 200. */
export function cleanGlossary(g: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(g)
      .map(([k, v]) => [k.trim().slice(0, 40), String(v).trim().slice(0, 200)] as const)
      .filter(([k, v]) => k && v)
      .slice(0, 30),
  );
}

export function useBisque(): Ctx {
  const c = useContext(BisqueContext);
  if (!c) throw new Error("Bisque components must be inside <BisqueProvider>");
  return c;
}

let idSeq = 0;
const newId = () => `a_${Date.now().toString(36)}${(++idSeq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/**
 * A view of whatever record `ref` holds now, so a runner built once calls the
 * host's latest handlers. It reports only the record's own entries, so
 * `own()` finds them and nothing on Object.prototype.
 */
function liveRecord<V>(ref: { current: Record<string, V> }): Record<string, V> {
  return new Proxy({} as Record<string, V>, {
    get: (_, k) => (typeof k === "string" ? own(ref.current, k) : undefined),
    has: (_, k) => typeof k === "string" && Object.hasOwn(ref.current, k),
    ownKeys: () => Object.keys(ref.current),
    getOwnPropertyDescriptor: (_, k) =>
      typeof k === "string" && Object.hasOwn(ref.current, k) ? { value: ref.current[k], enumerable: true, configurable: true, writable: false } : undefined,
  });
}

export function BisqueProvider(p: BisqueProviderProps) {
  const manifest = useMemo(() => toManifest(p.config), [p.config]);
  const identityRef = useRef(p.identity);
  identityRef.current = p.identity;
  const identity = useCallback(() => (typeof identityRef.current === "function" ? identityRef.current() : identityRef.current), []);
  const locale = identity().locale;
  // A session token says who is asking: when that changes without a reload, the cached one must not be sent again.
  const who = (({ tenant, user, role }) => `${tenant}\u0000${user}\u0000${role}`)(identity());
  const conductorRef = useRef(p.conductor);
  conductorRef.current = p.conductor;
  const firstWho = useRef(who);
  useEffect(() => {
    if (who !== firstWho.current) conductorRef.current?.forget?.();
    firstWho.current = who;
  }, [who]);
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
      handlers: liveRecord(handlersRef),
      identity,
      confirm: (req) => new Promise<boolean>((resolve) => setConfirms((q) => [...q, { id: ++idSeq, req, resolve }])),
      flag: (_, message) => toast(`⚠ ${t(identity().locale, "undeclared")}: ${message}`),
    });
    return async (req: Parameters<typeof run>[0]) => {
      const out = await run(req);
      const policy = own(p.config.intents, req.intent)?.policy;
      if (out.ok && policy !== "silent") {
        const n = req.calls.length;
        const label = own(p.config.intents, req.intent)?.label;
        const name = typeof label === "string" ? label : (label?.[identity().locale] ?? label?.[manifest.defaultLocale] ?? req.intent);
        toast(`${name}${n > 1 ? ` × ${n}` : ""} ✓`, out.undo);
      } else if (!out.ok && out.error !== "cancelled") toast(out.message, out.undo);
      return out;
    };
  }, [p.config, manifest, identity, toast]);

  const navRef = useRef(p.navigation ?? {});
  navRef.current = p.navigation ?? {};
  const navigate = useMemo(() => createNavigator(p.config, liveRecord(navRef)), [p.config]);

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
    async (draft: Draft, opts: { artifact?: Artifact; history?: Artifact["history"] }) => {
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

  /**
   * Menu actions resolve, never reject: they are called as `void b.revert(a)`,
   * so a conflict or a store error becomes a toast, and the list reloads
   * either way so it shows what is really stored.
   */
  const guarded = useCallback(
    async (f: () => Promise<void>) => {
      try {
        await f();
      } catch (e) {
        toast(e instanceof RevisionConflict ? t(identity().locale, "changedElsewhere") : e instanceof Error ? e.message : String(e));
      } finally {
        refresh();
      }
    },
    [toast, identity, refresh],
  );

  /** Undo writes the previous revision forward as a new one; history is never rewritten (P5). */
  const revert = useCallback(
    (a: Artifact) =>
      guarded(async () => {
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
      }),
    [p.store, identity, guarded],
  );

  const setVisibility = useCallback(
    (a: Artifact, v: Artifact["visibility"]) =>
      guarded(async () => void (await p.store.saveRevision({ ...a, visibility: v, updatedAt: new Date().toISOString(), updatedBy: identity().user }, a.rev))),
    [p.store, identity, guarded],
  );

  /** Saves a user-made change only when the host's validator accepts it, as for any proposal (Invariant 3). */
  const checked = useCallback(
    (draft: Draft): boolean => {
      const v = validateDraft(draft, manifest, { role: identity().role });
      if (!v.ok) toast(`${t(identity().locale, "rejected")}: ${v.problems[0]?.message ?? ""}`);
      return v.ok;
    },
    [manifest, identity, toast],
  );

  const rename = useCallback(
    async (a: Artifact, title: string) => {
      const me = identity();
      const text = title.replace(/\s+/g, " ").trim().slice(0, 80);
      if (!text || a.owner !== me.user) return false;
      const draft: Draft = { ...a.draft, body: { ...a.draft.body, title: { ...a.draft.body.title, [me.locale]: text } } };
      if (!checked(draft)) return false;
      let ok = false;
      await guarded(async () => {
        await p.store.saveRevision({ ...a, draft, updatedAt: new Date().toISOString(), updatedBy: me.user }, a.rev);
        ok = true;
        toast(`${t(me.locale, "renamed")}: ${text}`);
      });
      return ok;
    },
    [identity, checked, guarded, p.store, toast],
  );

  const restore = useCallback(
    async (a: Artifact, rev: number) => {
      const me = identity();
      if (a.owner !== me.user || rev >= a.rev) return false;
      const old = (await p.store.history(a.id)).find((r) => r.rev === rev);
      // Saved under an older contract, it may no longer fit: the same check as any change decides.
      if (!old || !checked(old.draft)) return false;
      let ok = false;
      await guarded(async () => {
        await p.store.saveRevision({ ...a, draft: old.draft, visibility: old.visibility ?? a.visibility, updatedAt: new Date().toISOString(), updatedBy: me.user }, a.rev);
        ok = true;
        toast(`${t(me.locale, "restored")} ${rev}`);
      });
      return ok;
    },
    [identity, checked, guarded, p.store, toast],
  );

  const duplicate = useCallback(
    async (a: Artifact) => {
      const me = identity();
      const suffix = ` (${t(me.locale, "copyOf")})`;
      const title = Object.fromEntries(Object.entries(a.draft.body.title).map(([l, x]) => [l, `${x.slice(0, 80 - suffix.length)}${suffix}`]));
      const draft: Draft = { ...a.draft, body: { ...a.draft.body, title } };
      if (!checked(draft)) return null;
      let saved: Artifact | null = null;
      await guarded(async () => {
        // The conversation that made someone else's view holds their words; a copy for another user starts without it.
        // Listing may leave history out; the owner's own copy keeps it, read from the store.
        const history = a.owner === me.user ? (a.history ?? (await p.store.get(a.id))?.history) : undefined;
        saved = await apply(draft, { history });
        toast(`${t(me.locale, "duplicated")}: ${localize(title, me.locale, manifest.defaultLocale)}`);
      });
      return saved;
    },
    [identity, checked, guarded, apply, toast, manifest.defaultLocale, p.store],
  );

  const remove = useCallback((a: Artifact) => guarded(() => p.store.archive(a.id, identity().user)), [p.store, identity, guarded]);

  const hide = useCallback((a: Artifact) => guarded(() => p.store.setHidden(a.id, identity().user, true)), [p.store, identity, guarded]);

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

  // Only well-formed terms travel: the protocol refuses the request otherwise.
  const glossary = useMemo(() => cleanGlossary(p.glossary ?? {}), [p.glossary]);
  const glossaryRef = useRef(p.onGlossaryChange);
  glossaryRef.current = p.onGlossaryChange;
  const canEditGlossary = !!p.onGlossaryChange && canWorkspace(manifest, identity().role);
  const saveGlossary = useCallback(
    async (g: Record<string, string>): Promise<ThemeApplyResult> => {
      const f = glossaryRef.current;
      if (!f || !canWorkspace(manifest, identity().role)) return { ok: false, message: "Only workspace admins can change the glossary." };
      try {
        return (await f(cleanGlossary(g))) ?? { ok: true };
      } catch (e) {
        return { ok: false, message: e instanceof Error ? e.message : String(e) };
      }
    },
    [manifest, identity],
  );
  const templateEventRef = useRef(p.onTemplateEvent);
  templateEventRef.current = p.onTemplateEvent;
  const onTemplateEvent = useCallback((e: TemplateEvent) => templateEventRef.current?.(e), []);
  const { templateList, canReviewTemplates, submitTemplate, reviewTemplate, withdrawTemplate, installTemplate, templateDraft } = useTemplateActions({
    store: p.templates,
    manifest,
    identity,
    toast,
    apply,
    onEvent: onTemplateEvent,
  });

  const [defaultPrefs] = useState(() => localStoragePreferenceStore());
  const preferences = p.preferences ?? defaultPrefs;
  const feedbackRef = useRef(p.onFeedback);
  feedbackRef.current = p.onFeedback;
  const hasFeedback = !!p.onFeedback;
  const feedback = useMemo(() => (hasFeedback ? (f: ComposerFeedback) => feedbackRef.current?.(f) : undefined), [hasFeedback]);

  // Compared by value: hosts usually write the palette inline, a new array on every render.
  const paletteKey = p.palette?.join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: paletteKey is the palette's value.
  const hostPalette = useMemo(() => safePalette(p.palette), [paletteKey]);
  // The user's display choices for Bisque's own chrome (never the host's), read from their preferences.
  const { tenant: dTenant, user: dUser } = identity();
  const [display] = usePreferenceIn(preferences, { tenant: dTenant, user: dUser }, "display");
  const palette = display.palette === "colorblind" ? COLORBLIND_PALETTE : hostPalette;
  const rootClass = ["bq-root", display.density === "compact" && "bq-compact", display.text === "large" && "bq-large", display.motion === "reduced" && "bq-calm"]
    .filter(Boolean)
    .join(" ");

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
      rename,
      restore,
      duplicate,
      refresh,
      theme,
      canTheme,
      applyTheme,
      previewTheme,
      canAutomate: canAuto,
      applyAutomation,
      feedback,
      preferences,
      glossary,
      canEditGlossary,
      saveGlossary,
      templates: p.templates,
      templateList,
      canReviewTemplates,
      submitTemplate,
      reviewTemplate,
      withdrawTemplate,
      installTemplate,
      templateDraft,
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
      rename,
      restore,
      duplicate,
      refresh,
      theme,
      canTheme,
      applyTheme,
      previewTheme,
      canAuto,
      applyAutomation,
      feedback,
      preferences,
      glossary,
      canEditGlossary,
      saveGlossary,
      p.templates,
      templateList,
      canReviewTemplates,
      submitTemplate,
      reviewTemplate,
      withdrawTemplate,
      installTemplate,
      templateDraft,
    ],
  );

  return (
    <BisqueContext.Provider value={ctx}>
      <style>{STYLES}</style>
      <div className={rootClass} style={p.chrome ? chromeVars(p.chrome) : themeVars(manifest, p.theme)}>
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
