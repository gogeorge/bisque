import { useMemo } from "react";
import { canWorkspace, extensionPoint } from "@bisquejs/contract";
import {
  applySurface,
  cellFields,
  describePatchDraft,
  evalCell,
  isPatchDraft,
  isTone,
  validatePatchDraft,
  type Artifact,
  type CellValue,
  type PatchDraft,
  type SurfaceItem,
  type Tone,
} from "@bisquejs/spec";
import { formatCell } from "./format";
import { t } from "./i18n";
import { useBisque } from "./provider";
import { useSlotArtifacts } from "./slot";

type PatchArtifact = Artifact & { draft: PatchDraft };

/** Saved patches on a target, in the order they apply: the team's first, then the user's own; within each, oldest first. */
function useSavedPatches(target: string): PatchArtifact[] {
  const saved = useSlotArtifacts(target);
  return useMemo(() => {
    const rank = (a: Artifact) => (a.visibility === "workspace" ? 0 : 1);
    return saved.filter((a): a is PatchArtifact => isPatchDraft(a.draft)).sort((a, b) => rank(a) - rank(b) || (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  }, [saved]);
}

/** The patches in force: saved ones that still pass the contract, plus the one being previewed. */
function usePatches(target: string): { id: string; draft: PatchDraft }[] {
  const { manifest, identity, patchPreview } = useBisque();
  const saved = useSavedPatches(target);
  const role = identity().role;
  return useMemo(() => {
    const all = saved.map((a) => ({ id: a.id, draft: a.draft }));
    if (patchPreview?.draft.placement.slot === target) {
      const at = all.findIndex((x) => x.id === patchPreview.replaces);
      const shown = { id: "preview", draft: patchPreview.draft };
      if (at >= 0) all[at] = shown;
      else all.push(shown);
    }
    return all.filter((x) => validatePatchDraft(x.draft, manifest, { role }).ok);
  }, [saved, patchPreview, manifest, role, target]);
}

/**
 * A surface's items as this user arranged them. The host draws them:
 *
 *   const items = useSurface("nav.main");
 *   items.filter((i) => !i.hidden).map((i) => <NavLink key={i.id} to={routes[i.id]}>{i.label}</NavLink>)
 *
 * Hidden items are returned too, so a page can still offer them elsewhere.
 * Hiding is not access control: keep the host's own checks on what each item opens.
 */
export function useSurface(id: string): SurfaceItem[] {
  const { manifest, locale } = useBisque();
  const patches = usePatches(id);
  const surface = manifest.surfaces?.[id];
  return useMemo(
    () =>
      surface
        ? applySurface(
            surface,
            patches.flatMap((p) => (p.draft.change ? [p.draft.change] : [])),
            locale,
            manifest.defaultLocale,
          )
        : [],
    [surface, patches, locale, manifest.defaultLocale],
  );
}

export type ExtensionColumn = {
  id: string;
  title: string;
  /** The raw value, for sorting. */
  value: (row: Record<string, unknown>) => CellValue;
  /** The value as text in the user's locale; empty when the row has none. */
  text: (row: Record<string, unknown>) => string;
};
export type ExtensionResult = {
  /** One column for each number or label patch. */
  columns: ExtensionColumn[];
  /** The row's tone, from the first tone patch that marks it. */
  tone: (row: Record<string, unknown>) => Tone | undefined;
};

/**
 * What users added to an extension point. `row` holds the resource's fields
 * under their contract names; pass at least those the host's table shows.
 * A row without a field the patch reads gets an empty cell, not a guess.
 */
export function useExtension(id: string): ExtensionResult {
  const { manifest, locale, today } = useBisque();
  const patches = usePatches(id);
  const row = extensionPoint(manifest, id)?.row;
  return useMemo(() => {
    const day = today ?? new Date().toISOString().slice(0, 10);
    const cells = patches.flatMap((p) => {
      const cell = p.draft.cell;
      if (!cell || !row) return [];
      const needs = cellFields(cell);
      const value = (r: Record<string, unknown>): CellValue =>
        needs.every((f) => r[f] !== undefined) ? evalCell(cell, r, { today: day, locale, fallback: manifest.defaultLocale }) : null;
      return [{ id: p.id, draft: p.draft, cell, value }];
    });
    return {
      columns: cells
        .filter((c) => !("tones" in c.cell))
        .map(({ id: key, draft, cell, value }) => ({
          id: key,
          title: draft.title[locale] ?? draft.title[manifest.defaultLocale],
          value,
          text: (r) => {
            const v = value(r);
            return v === null ? "" : typeof v === "string" ? v : formatCell(v, ("format" in cell && cell.format) || "number", locale);
          },
        })),
      tone: (r) => {
        for (const c of cells) {
          if (!("tones" in c.cell)) continue;
          const v = c.value(r);
          if (isTone(v)) return v;
        }
        return undefined;
      },
    };
  }, [patches, row, today, locale, manifest.defaultLocale]);
}

/**
 * The "Customize" button for a surface or extension point, and the list of
 * changes in force there with ways to revise, share, hide or remove each.
 * Put it next to what it changes.
 */
export function BisqueCustomize({ target, className }: { target: string; className?: string }) {
  const b = useBisque();
  const { manifest, locale } = b;
  const patches = useSavedPatches(target);
  const me = b.identity();
  if (!manifest.surfaces?.[target] && !extensionPoint(manifest, target)) {
    if (typeof console !== "undefined") console.warn(`[bisque] <BisqueCustomize target="${target}"> is not a surface or extension point in the contract`);
    return null;
  }
  if (!b.conductor && !patches.length) return null;
  return (
    <div className={`bq-customize${className ? ` ${className}` : ""}`} data-bisque-customize={target}>
      {b.conductor && (
        <button type="button" className="bq-link bq-small" onClick={() => b.openComposer({ slot: target, context: {} })}>
          {t(locale, "customize")}
        </button>
      )}
      {patches.length > 0 && (
        <details>
          <summary className="bq-small">
            {t(locale, "yourChanges")} ({patches.length})
          </summary>
          <ul className="bq-diff">
            {patches.map((a) => {
              const d = describePatchDraft(a.draft, manifest, { locale });
              const mine = a.owner === me.user;
              const ok = validatePatchDraft(a.draft, manifest, { role: me.role }).ok;
              const actions: [string, () => void][] = [];
              if (mine && b.conductor) actions.push([t(locale, "edit"), () => b.openComposer({ slot: target, context: {}, artifact: a })]);
              if (mine && canWorkspace(manifest, me.role))
                actions.push(
                  a.visibility === "private"
                    ? [t(locale, "shareTeam"), () => void b.setVisibility(a, "workspace")]
                    : [t(locale, "makePrivate"), () => void b.setVisibility(a, "private")],
                );
              actions.push(mine ? [t(locale, "remove"), () => void b.remove(a)] : [t(locale, "hideForMe"), () => void b.hide(a)]);
              return (
                <li key={a.id}>
                  <b>{d.title}</b> {!ok && <span className="bq-badge">{t(locale, "needsAttention")}</span>}
                  {a.visibility === "workspace" && <span className="bq-badge">{mine ? t(locale, "workspace") : `${t(locale, "by")} ${a.ownerName ?? a.owner}`}</span>}
                  <div className="bq-muted bq-small">{d.lines.join(" ")}</div>
                  {actions.map(([label, run]) => (
                    <button type="button" key={label} className="bq-link bq-small" onClick={run}>
                      {label}
                    </button>
                  ))}
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </div>
  );
}
