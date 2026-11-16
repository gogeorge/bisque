import { own } from "@bisque/core";
import { useEffect, useState } from "react";
import { localize, type Artifact } from "@bisque/spec";
import { ArtifactView, type Arrangement } from "./artifact-view";
import type { Preference } from "./prefs";
import type { RendererMap } from "./renderers";
import { useBisque, usePreference } from "./provider";
import { t } from "./i18n";
import { BisqueTemplates } from "./templates";

/** Artifacts placed in a slot that this user can see, minus the ones they hid. */
export function useSlotArtifacts(slot: string): Artifact[] {
  const { store, identity, artifactsVersion } = useBisque();
  const [list, setList] = useState<Artifact[]>([]);
  const { tenant, user } = identity();
  // biome-ignore lint/correctness/useExhaustiveDependencies: artifactsVersion is the signal to list again.
  useEffect(() => {
    let live = true;
    store.list({ tenant, user, slot }).then((xs) => live && setList(xs.filter((a) => !a.hiddenBy?.includes(user))));
    return () => void (live = false);
  }, [store, tenant, user, slot, artifactsVersion]);
  return list;
}

/** Pinned views first, then the user's own order, then the rest in the order they were made. */
export function arrange(list: Artifact[], layout: Preference<"layout">): Artifact[] {
  const rank = (a: Artifact) => {
    const o = layout.order.indexOf(a.id);
    return o < 0 ? layout.order.length + list.indexOf(a) : o;
  };
  const pinned = (a: Artifact) => (layout.pinned.includes(a.id) ? 0 : 1);
  return [...list].sort((a, b) => pinned(a) - pinned(b) || rank(a) - rank(b));
}

export type BisqueSlotProps = {
  /** A slot declared in the contract. */
  id: string;
  /** Values for the context keys the slot declares (e.g. `{ month: "2026-10-01" }`). */
  context?: Record<string, unknown>;
  /** Replace catalog components with the host's own (issue I4). */
  renderers?: RendererMap;
  className?: string;
};

/**
 * A named place on a host page where artifacts render (Definition 1, S).
 * Renders saved artifacts in order, then an "Add a view" affordance with the
 * slot's starter prompts when authoring is on.
 */
export function BisqueSlot({ id, context = {}, renderers, className }: BisqueSlotProps) {
  const b = useBisque();
  const slot = own(b.manifest.slots, id);
  const listed = useSlotArtifacts(id);
  const [layout, setLayout] = usePreference("layout", id);
  const [picking, setPicking] = useState(false);
  const artifacts = arrange(listed, layout);
  if (!slot) {
    if (typeof console !== "undefined") console.warn(`[bisque] <BisqueSlot id="${id}"> is not declared in the contract`);
    return null;
  }
  // Only this user's arrangement changes: the views themselves, and everyone else's order, stay as they are.
  const arrangeFor = (a: Artifact, i: number): Arrangement => {
    const has = (list: string[]) => list.includes(a.id);
    const toggle = (k: "narrow" | "collapsed" | "pinned") => void setLayout((l) => ({ ...l, [k]: l[k].includes(a.id) ? l[k].filter((x) => x !== a.id) : [...l[k], a.id] }));
    const move = (d: -1 | 1) =>
      void setLayout((l) => {
        const ids = artifacts.map((x) => x.id);
        const j = i + d;
        if (j < 0 || j >= ids.length) return l;
        [ids[i], ids[j]] = [ids[j], ids[i]];
        return { ...l, order: ids };
      });
    return {
      pinned: has(layout.pinned),
      narrow: has(layout.narrow),
      collapsed: has(layout.collapsed),
      // A view moves only among views pinned like it, so pinning stays the first rule of the order.
      canMoveUp: i > 0 && layout.pinned.includes(artifacts[i - 1].id) === has(layout.pinned),
      canMoveDown: i < artifacts.length - 1 && layout.pinned.includes(artifacts[i + 1].id) === has(layout.pinned),
      move,
      toggle,
    };
  };
  const ctx = Object.fromEntries(slot.context.map((k) => [k, context[k]]));
  const canAuthor = !!b.conductor && slot.accepts.includes("spec");
  // Templates need no assistant: adding one is a copy, checked like any other view.
  const fitting = slot.accepts.includes("spec") ? b.templateList.filter((x) => x.status === "published" && !!b.templateDraft(x, id).draft).length : 0;
  return (
    <div className={`bq-slot${className ? ` ${className}` : ""}`} data-bisque-slot={id}>
      {artifacts.map((a, i) => (
        <ArtifactView key={a.id} artifact={a} context={ctx} renderers={renderers} arrangement={arrangeFor(a, i)} />
      ))}
      {picking && fitting > 0 && <BisqueTemplates slot={id} context={ctx} />}
      {(canAuthor || fitting > 0) && (
        <div className="bq-empty">
          {canAuthor && (
            <button type="button" className="bq-btn" onClick={() => b.openComposer({ slot: id, context: ctx })}>
              + {t(b.locale, "addView")}
            </button>
          )}
          {fitting > 0 && (
            <button type="button" className="bq-btn" aria-expanded={picking} onClick={() => setPicking((x) => !x)}>
              {t(b.locale, "fromTemplates")} ({fitting})
            </button>
          )}
          {canAuthor && !artifacts.length && slot.starters.length > 0 && (
            <>
              <span>{t(b.locale, "try")}</span>
              {slot.starters.map((s) => (
                <button type="button" key={s} className="bq-chip" onClick={() => b.openComposer({ slot: id, context: ctx, prompt: s })}>
                  {s}
                </button>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export type BisqueNavProps = {
  /** A slot that accepts pages, e.g. `nav.primary`. */
  slot: string;
  current?: string | null;
  onSelect: (artifactId: string) => void;
  /** Render each entry with the host's own nav item markup. */
  renderItem?: (item: { id: string; label: string; active: boolean; select: () => void }) => React.ReactNode;
  context?: Record<string, unknown>;
};

/**
 * Nav entries for user-made pages (Flow B). Hosts usually render these inside
 * their own sidebar with `renderItem`; the default is a plain list.
 */
export function BisqueNav({ slot, current, onSelect, renderItem, context = {} }: BisqueNavProps) {
  const b = useBisque();
  const artifacts = useSlotArtifacts(slot);
  const items = artifacts.map((a) => ({
    id: a.id,
    label: localize(a.draft.placement.label ?? a.draft.body.title, b.locale, b.manifest.defaultLocale),
    active: a.id === current,
    select: () => onSelect(a.id),
  }));
  const canAuthor = !!b.conductor && own(b.manifest.slots, slot)?.accepts.includes("page");
  return (
    <>
      {items.map((it) =>
        renderItem ? (
          <span key={it.id}>{renderItem(it)}</span>
        ) : (
          <button type="button" key={it.id} className={`bq-link${it.active ? " bq-active" : ""}`} aria-current={it.active ? "page" : undefined} onClick={it.select}>
            {it.label}
          </button>
        ),
      )}
      {canAuthor && (
        <button type="button" className="bq-link bq-muted" onClick={() => b.openComposer({ slot, context })}>
          + {t(b.locale, "addPage")}
        </button>
      )}
    </>
  );
}

/** The body of a user-made page, for the host to render in its main area. */
export function BisquePage({ slot, id, context = {}, renderers }: { slot: string; id: string; context?: Record<string, unknown>; renderers?: RendererMap }) {
  const artifacts = useSlotArtifacts(slot);
  const a = artifacts.find((x) => x.id === id);
  if (!a) return null;
  return (
    <div className="bq-slot" data-bisque-page={id}>
      <ArtifactView artifact={a} context={context} renderers={renderers} />
    </div>
  );
}
