import { useEffect, useState } from "react";
import { slotTakesCode } from "@bisquejs/contract";
import { draftTitle, localize, type Artifact } from "@bisquejs/spec";
import { ArtifactView } from "./artifact-view";
import type { RendererMap } from "./renderers";
import { useBisque } from "./provider";
import { t } from "./i18n";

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
  const slot = b.manifest.slots[id];
  const artifacts = useSlotArtifacts(id);
  if (!slot) {
    if (typeof console !== "undefined") console.warn(`[bisque] <BisqueSlot id="${id}"> is not declared in the contract`);
    return null;
  }
  // Values code set with bisque.emit win over the host's until the page changes.
  const ctx = Object.fromEntries(slot.context.map((k) => [k, k in b.emitted ? b.emitted[k] : context[k]]));
  const canAuthor = !!b.conductor && (slot.accepts.includes("spec") || (slotTakesCode(slot) && b.canTurbo));
  return (
    <div className={`bq-slot${className ? ` ${className}` : ""}`} data-bisque-slot={id}>
      {artifacts.map((a) => (
        <ArtifactView key={a.id} artifact={a} context={ctx} renderers={renderers} />
      ))}
      {canAuthor && (
        <div className="bq-empty">
          <button type="button" className="bq-btn" onClick={() => b.openComposer({ slot: id, context: ctx })}>
            + {t(b.locale, "addView")}
          </button>
          {!artifacts.length && slot.starters.length > 0 && (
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
    label: a.draft.placement.label ? localize(a.draft.placement.label, b.locale, b.manifest.defaultLocale) : draftTitle(a.draft, b.locale, b.manifest.defaultLocale),
    active: a.id === current,
    select: () => onSelect(a.id),
  }));
  const canAuthor = !!b.conductor && b.manifest.slots[slot]?.accepts.includes("page");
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
