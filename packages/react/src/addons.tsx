import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { checkHookValue, checkLayout, type LayoutArrangement } from "@bisquejs/contract";
import { ADDON_SLOT, draftTitle, isCodeDraft, localize, validateCodeDraft, type Artifact, type CodeDraft } from "@bisquejs/spec";
import { loadTurbo, TurboInstance, type TurboFailure, type TurboMeta } from "@bisquejs/turbo";
import { useBisque } from "./provider";
import { codeHost, isBlocked } from "./turbo-host";
import { TurboView } from "./turbo-view";
import { t } from "./i18n";

/**
 * Add-ons: code artifacts placed across the app (`placement.slot: "@addon"`)
 * rather than in one slot. Each runs in the background in its own
 * interpreter, with the same bridge as any code artifact, and offers the
 * host what it declared: values for the host's extension points (an extra
 * column, a row colour), arrangements of the host's layouts, commands for
 * the command list, and a view to open in a host dialog.
 *
 * Everything an add-on hands the host is data the host checks against the
 * contract (`checkHookValue`, `checkLayout`) and draws with its own markup.
 */

export type HookColumn = {
  addonId: string;
  /** The column's heading: the add-on's label for this hook, or the add-on's name. */
  label: string;
  /** One value per row given, checked against the extension point's return type; null where the code gave nothing usable. */
  values: (string | number | boolean | null)[];
};

export type AddonCommand = { id: string; addonId: string; addon: string; label: string; keys?: string; run: () => void };

export type RunningAddon = { artifact: Artifact; draft: CodeDraft; label: string; meta: TurboMeta | null; failure: TurboFailure | null };

type AddonCtx = {
  /** Bumps whenever any add-on redraws: hook values and layouts may have changed. */
  version: number;
  addons: RunningAddon[];
  hook: (point: string, rows: Record<string, unknown>[]) => HookColumn[];
  layout: (id: string) => (LayoutArrangement & { addonId: string; addon: string }) | null;
  commands: AddonCommand[];
  open: (addonId: string) => void;
};

const EMPTY: AddonCtx = { version: 0, addons: [], hook: () => [], layout: () => null, commands: [], open: () => {} };
const Ctx = createContext<AddonCtx>(EMPTY);

/** The running add-ons, for a host that lists them (a settings page, say). */
export function useBisqueAddons(): AddonCtx {
  return useContext(Ctx);
}

/**
 * Values add-ons give for one of the host's extension points, one column per
 * add-on that fills it. Pass the rows the host is about to draw; draw each
 * column with the host's own cells. Recomputed when rows change or an add-on
 * redraws. Rows are trimmed to the point's declared fields before the code
 * sees them.
 */
export function useBisqueHook(point: string, rows: Record<string, unknown>[]): HookColumn[] {
  const a = useContext(Ctx);
  // biome-ignore lint/correctness/useExhaustiveDependencies: version is the signal that add-on state changed.
  return useMemo(() => a.hook(point, rows), [a, point, rows, a.version]);
}

/**
 * An add-on's arrangement of one of the host's layouts, checked against the
 * contract: every section exactly once, required sections never hidden, short
 * plain-text labels. null when no add-on rearranges it: use the host's own.
 */
export function useBisqueLayout(id: string): (LayoutArrangement & { addonId: string; addon: string }) | null {
  const a = useContext(Ctx);
  // biome-ignore lint/correctness/useExhaustiveDependencies: version is the signal that add-on state changed.
  return useMemo(() => a.layout(id), [a, id, a.version]);
}

/** Commands add-ons offer, for a host that shows them in its own menu. */
export function useBisqueCommands(): AddonCommand[] {
  return useContext(Ctx).commands;
}

type Live = { inst: TurboInstance; draft: CodeDraft; artifact: Artifact; label: string; meta: TurboMeta | null; failure: TurboFailure | null };

export function AddonProvider({ children }: { children: ReactNode }) {
  const b = useBisque();
  const bRef = useRef(b);
  bRef.current = b;
  const [list, setList] = useState<Artifact[]>([]);
  const [version, setVersion] = useState(0);
  const [opened, setOpened] = useState<string | null>(null);
  const live = useRef(new Map<string, Live>());
  const { tenant, user, role } = b.identity();
  const on = b.canTurbo && b.features.addons !== "off" && b.turboPolicy.addons !== false;

  // biome-ignore lint/correctness/useExhaustiveDependencies: artifactsVersion is the signal to list again.
  useEffect(() => {
    if (!on) {
      setList([]);
      return;
    }
    let ok = true;
    b.store.list({ tenant, user, slot: ADDON_SLOT }).then(
      (xs) =>
        ok &&
        setList(
          xs.filter(
            (a) =>
              a.status === "live" &&
              !a.hiddenBy?.includes(user) &&
              isCodeDraft(a.draft) &&
              a.draft.placement.slot === ADDON_SLOT &&
              // Checked again before it runs, against the contract and role as they are now.
              validateCodeDraft(a.draft, b.manifest, { role }).ok,
          ),
        ),
      () => ok && setList([]),
    );
    return () => void (ok = false);
  }, [on, b.store, b.manifest, tenant, user, role, b.artifactsVersion]);

  // Start what is new or changed; stop what is gone.
  const key = list.map((a) => `${a.id}:${a.rev}`).join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: key is the list's value.
  useEffect(() => {
    let current = true;
    const want = new Map(list.map((a) => [a.id, a]));
    for (const [id, l] of live.current)
      if (want.get(id)?.rev !== l.artifact.rev) {
        l.inst.dispose();
        live.current.delete(id);
      }
    const bump = () => current && setVersion((v) => v + 1);
    for (const a of list) {
      if (live.current.has(a.id)) continue;
      const draft = a.draft as CodeDraft;
      const label = draft.placement.label ? localize(draft.placement.label, b.locale, b.manifest.defaultLocale) : draftTitle(draft, b.locale, b.manifest.defaultLocale);
      Promise.all([loadTurbo(), b.memory.load(a.id).catch(() => undefined), isBlocked(b.turboPolicy, a.id, draft.source)]).then(([mod, store, off]) => {
        if (!current || off || live.current.has(a.id)) return;
        const host = codeHost({
          draft,
          artifactId: a.id,
          title: label,
          b: () => bRef.current,
          open: () => {
            setOpened(a.id);
            return true;
          },
        });
        const entry: Live = { inst: null as unknown as TurboInstance, draft, artifact: a, label, meta: null, failure: null };
        entry.inst = new TurboInstance(mod, {
          host,
          env: {
            context: bRef.current.emitted,
            locale: b.locale,
            today: b.today ?? new Date().toISOString().slice(0, 10),
            preview: false,
            theme: b.theme,
            ...(store ? { store } : {}),
          },
          icons: b.turboPolicy.icons,
          off: b.featuresOff,
          onDraw: () => {
            entry.meta = entry.inst.meta();
            bump();
          },
          onError: (f) => {
            entry.failure = f;
            bump();
          },
        });
        live.current.set(a.id, entry);
        entry.inst.start(draft.source);
        entry.meta = entry.inst.meta();
        bump();
      });
    }
    return () => void (current = false);
  }, [key]);

  // Stop everything on unmount.
  useEffect(
    () => () => {
      for (const l of live.current.values()) l.inst.dispose();
      live.current.clear();
    },
    [],
  );

  // Emitted context, locale and theme pass in; the host's data changing runs load again.
  const envKey = JSON.stringify([b.emitted, b.locale, b.today, b.theme]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: envKey is the env's value.
  useEffect(() => {
    for (const l of live.current.values())
      l.inst.setEnv({ context: b.emitted, locale: b.locale, today: b.today ?? new Date().toISOString().slice(0, 10), preview: false, theme: b.theme });
  }, [envKey]);
  useEffect(() => {
    if (b.dataVersion) for (const l of live.current.values()) l.inst.reload();
  }, [b.dataVersion]);

  const ctx = useMemo<AddonCtx>(() => {
    const running = [...live.current.values()];
    return {
      version,
      addons: running.map((l) => ({ artifact: l.artifact, draft: l.draft, label: l.label, meta: l.meta, failure: l.failure })),
      hook(point, rows) {
        const ep = b.manifest.extensionPoints[point];
        if (!ep) return [];
        const fields = ep.fields ? Object.keys(ep.fields) : null;
        const given = fields ? rows.map((r) => Object.fromEntries(fields.filter((f) => f in r).map((f) => [f, r[f]]))) : rows;
        const out: HookColumn[] = [];
        for (const l of running) {
          if (!l.draft.manifest.provides?.hooks?.includes(point) || !l.meta?.hooks[point]) continue;
          const raw = l.inst.hook(point, given);
          if (!raw) continue;
          const label = l.meta.hooks[point].label;
          out.push({
            addonId: l.artifact.id,
            label: (typeof label === "string" ? label : label ? localize(label, b.locale, b.manifest.defaultLocale) : "") || l.label,
            values: given.map((_, i) => checkHookValue(b.manifest, point, raw[i])),
          });
        }
        return out;
      },
      layout(id) {
        // The most recently changed add-on wins when two rearrange the same layout.
        const l = running
          .filter((x) => x.draft.manifest.provides?.layouts?.includes(id) && x.meta?.layouts.includes(id))
          .sort((x, y) => y.artifact.updatedAt.localeCompare(x.artifact.updatedAt))[0];
        if (!l) return null;
        const arr = checkLayout(b.manifest, id, l.inst.layout(id));
        return arr ? { ...arr, addonId: l.artifact.id, addon: l.label } : null;
      },
      commands: running.flatMap((l) =>
        (l.meta?.commands ?? []).map((c) => ({
          id: c.id,
          addonId: l.artifact.id,
          addon: l.label,
          label: (typeof c.label === "string" ? c.label : localize(c.label, b.locale, b.manifest.defaultLocale)).slice(0, 80),
          keys: c.keys,
          // A command is the user asking: it opens a gesture window for writes, as a click does.
          run: () => l.inst.runCommand(c.id, true),
        })),
      ),
      open: (id) => setOpened(id),
    };
  }, [version, b.manifest, b.locale]);

  const openedAddon = opened ? live.current.get(opened) : undefined;
  return (
    <Ctx.Provider value={on ? ctx : EMPTY}>
      {children}
      {openedAddon?.meta?.view && <AddonDialog addon={openedAddon} context={b.emitted} onClose={() => setOpened(null)} />}
    </Ctx.Provider>
  );
}

/**
 * The host's frame for an add-on's view (`bisque.open()`): labelled as Turbo
 * code with the add-on's name, a close button the code cannot cover, never
 * full screen.
 */
function AddonDialog({ addon, context, onClose }: { addon: Live; context: Record<string, unknown>; onClose: () => void }) {
  const b = useBisque();
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking the backdrop closes; Escape does the same, above.
    <div className="bq-overlay" role="presentation" onClick={onClose}>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: only keeps clicks inside the dialog from reaching the backdrop. */}
      <div className="bq-dialog bq-addon-dialog" role="dialog" aria-modal="true" aria-labelledby="bq-addon-title" onClick={(e) => e.stopPropagation()}>
        <div className="bq-addon-head">
          <h2 id="bq-addon-title" className="bq-dialog-title">
            {addon.label} <span className="bq-badge">{t(b.locale, b.features.code === "main" ? "codeBadge" : "turboBadge")}</span>
          </h2>
          <button type="button" className="bq-btn" onClick={onClose} aria-label={t(b.locale, "close")}>
            ×
          </button>
        </div>
        <div className="bq-addon-body">
          <TurboView draft={addon.draft} artifactId={addon.artifact.id} context={context} />
        </div>
      </div>
    </div>
  );
}

// ── Command palette ─────────────────────────────────────────────────────────

/** Keys the host and the browser keep: add-on commands cannot take them. */
const RESERVED = new Set(["a", "c", "v", "x", "z", "y", "f", "p", "s", "r", "w", "t", "n", "l", "q", "k", "tab", "enter", "escape", "f5"]);

type Combo = { mod: boolean; shift: boolean; alt: boolean; key: string };

function parseKeys(keys: string): Combo | null {
  const parts = keys
    .toLowerCase()
    .split("+")
    .map((x) => x.trim())
    .filter(Boolean);
  const key = parts.pop();
  if (!key || key.length > 6) return null;
  const c = { mod: parts.includes("mod") || parts.includes("ctrl") || parts.includes("cmd"), shift: parts.includes("shift"), alt: parts.includes("alt"), key };
  return c;
}

/** A command's own shortcut, if it is one it may have: a modifier, and not a key the host or browser keeps. */
export function commandCombo(keys: string | undefined): Combo | null {
  const c = keys ? parseKeys(keys) : null;
  if (!c || !(c.mod || c.alt)) return null;
  if (c.mod && !c.shift && !c.alt && RESERVED.has(c.key)) return null;
  if (c.key === "escape" || c.key === "tab" || c.key === "enter") return null;
  return c;
}

const matches = (c: Combo, e: KeyboardEvent) => c.mod === (e.metaKey || e.ctrlKey) && c.shift === e.shiftKey && c.alt === e.altKey && e.key.toLowerCase() === c.key;

export type BisqueCommandPaletteProps = {
  /** The shortcut that opens the list. Default `mod+k`. */
  shortcut?: string;
};

/**
 * A command list for add-on commands, opened with mod+K (or the host's own
 * shortcut). It also runs each command's own shortcut, except keys the host
 * and the browser keep (copy, paste, find, save, reload, close, …) and keys
 * without a modifier, so an add-on cannot take over typing.
 */
export function BisqueCommandPalette({ shortcut = "mod+k" }: BisqueCommandPaletteProps) {
  const b = useBisque();
  const commands = useBisqueCommands();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const cmdRef = useRef(commands);
  cmdRef.current = commands;
  useEffect(() => {
    const own = parseKeys(shortcut);
    const onKey = (e: KeyboardEvent) => {
      if (own && matches(own, e)) {
        e.preventDefault();
        setOpen((o) => !o);
        setQ("");
        setAt(0);
        return;
      }
      for (const c of cmdRef.current) {
        const combo = commandCombo(c.keys);
        if (combo && matches(combo, e)) {
          e.preventDefault();
          c.run();
          return;
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shortcut]);
  if (!open) return null;
  const shown = commands.filter((c) => `${c.label} ${c.addon}`.toLowerCase().includes(q.toLowerCase()));
  const run = (c: AddonCommand | undefined) => {
    if (!c) return;
    setOpen(false);
    c.run();
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking the backdrop closes the list.
    <div className="bq-overlay bq-palette-overlay" role="presentation" onClick={() => setOpen(false)}>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: only keeps clicks inside the list from reaching the backdrop. */}
      <div className="bq-dialog bq-palette" role="dialog" aria-modal="true" aria-label={t(b.locale, "commands")} onClick={(e) => e.stopPropagation()}>
        <input
          className="bq-input"
          // biome-ignore lint/a11y/noAutofocus: the list exists to be typed into.
          autoFocus
          value={q}
          placeholder={t(b.locale, "commandsSearch")}
          aria-label={t(b.locale, "commandsSearch")}
          onChange={(e) => {
            setQ(e.target.value);
            setAt(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") setOpen(false);
            else if (e.key === "ArrowDown") setAt((i) => Math.min(i + 1, shown.length - 1));
            else if (e.key === "ArrowUp") setAt((i) => Math.max(i - 1, 0));
            else if (e.key === "Enter") run(shown[at]);
          }}
        />
        {shown.length ? (
          <ul className="bq-palette-list">
            {shown.map((c, i) => (
              <li key={`${c.addonId}:${c.id}`}>
                <button
                  type="button"
                  className={`bq-palette-item${i === at ? " bq-active" : ""}`}
                  aria-current={i === at ? "true" : undefined}
                  onClick={() => run(c)}
                  onMouseEnter={() => setAt(i)}
                >
                  <span>{c.label}</span>
                  <span className="bq-muted bq-small">
                    {c.addon}
                    {commandCombo(c.keys) ? ` · ${c.keys}` : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="bq-muted bq-small">{t(b.locale, b.features.addons === "main" ? "commandsNoneMain" : "commandsNone")}</p>
        )}
      </div>
    </div>
  );
}
