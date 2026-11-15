import { useMemo, useState } from "react";
import { own } from "@bisque/core";
import { runIR, validateIR, type IRCond, type Row } from "@bisque/ir";
import type { Problem } from "@bisque/core";
import { useBisque, usePreference } from "./provider";
import { t } from "./i18n";

/**
 * Personalising the host's own screens, for hosts that opt in: each hook
 * keeps one user's choices as a typed preference, and the host keeps
 * rendering its own markup. Ids the host no longer lists are ignored, names
 * are short plain text, and nothing here reaches the conductor.
 */

export type NavItem = { id: string; label: string };
// Control characters (code points below 32, and 127) become spaces: a name is one line of plain text.
const plain = (s: string) =>
  [...s]
    .map((ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? " " : ch))
    .join("")
    .trim()
    .slice(0, 80);

/** One user's version of a host navigation list: entries hidden, reordered, renamed. */
export function usePersonalNav(listId: string, items: NavItem[]) {
  const [pref, setPref] = usePreference("nav", listId);
  const known = new Set(items.map((i) => i.id));
  const order = [...pref.order.filter((id) => known.has(id)), ...items.map((i) => i.id).filter((id) => !pref.order.includes(id))];
  const byId = new Map(items.map((i) => [i.id, i]));
  const all = order.map((id) => ({ ...byId.get(id)!, label: own(pref.names, id) ?? byId.get(id)!.label, original: byId.get(id)!.label, hidden: pref.hidden.includes(id) }));
  return {
    /** What to render: the user's order and names, without the entries they hid. */
    items: all.filter((i) => !i.hidden).map(({ id, label }) => ({ id, label })),
    all,
    setHidden: (id: string, hidden: boolean) => setPref((p) => ({ ...p, hidden: hidden ? [...new Set([...p.hidden, id])] : p.hidden.filter((x) => x !== id) })),
    move: (id: string, d: -1 | 1) =>
      setPref((p) => {
        const ids = [...order];
        const i = ids.indexOf(id);
        const j = i + d;
        if (i < 0 || j < 0 || j >= ids.length) return p;
        [ids[i], ids[j]] = [ids[j], ids[i]];
        return { ...p, order: ids };
      }),
    rename: (id: string, name: string | null) =>
      setPref((p) => {
        const names = { ...p.names };
        const clean = name === null ? "" : plain(name);
        if (clean && clean !== byId.get(id)?.label) names[id] = clean;
        else delete names[id];
        return { ...p, names };
      }),
    reset: () => setPref({ order: [], hidden: [], names: {} }),
  };
}

/** A small editor for usePersonalNav: show or hide, move, rename. The host places it in its settings. */
export function NavCustomizer({ listId, items }: { listId: string; items: NavItem[] }) {
  const { locale } = useBisque();
  const nav = usePersonalNav(listId, items);
  return (
    <ul className="bq-customize" aria-label={t(locale, "customizeNav")}>
      {nav.all.map((it, i) => (
        <li key={it.id}>
          <input type="checkbox" checked={!it.hidden} aria-label={`${t(locale, "show")}: ${it.original}`} onChange={(e) => void nav.setHidden(it.id, !e.target.checked)} />
          <input
            className="bq-customize-name"
            defaultValue={it.label}
            maxLength={80}
            aria-label={`${t(locale, "rename")} ${it.original}`}
            onBlur={(e) => void nav.rename(it.id, e.target.value)}
          />
          <button type="button" className="bq-link" disabled={i === 0} aria-label={`${t(locale, "moveUp")}: ${it.original}`} onClick={() => void nav.move(it.id, -1)}>
            ↑
          </button>
          <button
            type="button"
            className="bq-link"
            disabled={i === nav.all.length - 1}
            aria-label={`${t(locale, "moveDown")}: ${it.original}`}
            onClick={() => void nav.move(it.id, 1)}
          >
            ↓
          </button>
        </li>
      ))}
    </ul>
  );
}

export type HostColumn = { id: string; label: string };

/** One user's choice of columns for a host table: shown, ordered, and a default sort. */
export function useTableColumns(tableId: string, columns: HostColumn[]) {
  const [pref, setPref] = usePreference("columns", tableId);
  const known = new Set(columns.map((c) => c.id));
  const order = [...pref.order.filter((id) => known.has(id)), ...columns.map((c) => c.id).filter((id) => !pref.order.includes(id))];
  const byId = new Map(columns.map((c) => [c.id, c]));
  const all = order.map((id) => ({ ...byId.get(id)!, hidden: pref.hidden.includes(id) }));
  const visible = all.filter((c) => !c.hidden);
  return {
    columns: visible.map(({ id, label }) => ({ id, label })),
    all,
    sort: pref.sort && known.has(pref.sort.column) ? pref.sort : undefined,
    // The last visible column cannot be hidden: a table with no columns helps nobody.
    setHidden: (id: string, hidden: boolean) =>
      setPref((p) => (hidden && visible.length <= 1 ? p : { ...p, hidden: hidden ? [...new Set([...p.hidden, id])] : p.hidden.filter((x) => x !== id) })),
    move: (id: string, d: -1 | 1) =>
      setPref((p) => {
        const ids = [...order];
        const i = ids.indexOf(id);
        const j = i + d;
        if (i < 0 || j < 0 || j >= ids.length) return p;
        [ids[i], ids[j]] = [ids[j], ids[i]];
        return { ...p, order: ids };
      }),
    setSort: (column: string | null, dir: "asc" | "desc" = "asc") =>
      setPref((p) => (column && known.has(column) ? { ...p, sort: { column, dir } } : { order: p.order, hidden: p.hidden })),
  };
}

/** Rows sorted by a column the user chose; numbers compare as numbers. */
export function sortRows<R extends Row>(rows: R[], sort: { column: string; dir: "asc" | "desc" } | undefined): R[] {
  if (!sort) return rows;
  const k = sort.column;
  return [...rows].sort((a, b) => {
    const [x, y] = [a[k], b[k]];
    // Empty values go last whichever way the column is sorted.
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;
    const d = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
    return sort.dir === "desc" ? -d : d;
  });
}

/**
 * Filters a user saved on a host list of one contract resource, written as
 * query conditions. Each is validated against the contract and the user's
 * role before it is applied, so one saved under another role, or before a
 * field was renamed, simply stops applying.
 */
export function useSavedFilters(listId: string, resource: string) {
  const b = useBisque();
  const [pref, setPref] = usePreference("filters", listId);
  const role = b.identity().role;
  const check = (where: unknown[]): Problem[] => {
    const key = own(b.manifest.resources, resource)?.key ?? "id";
    return validateIR({ scan: resource, where, select: [key], limit: 1 }, b.manifest, { role, params: {} }).problems;
  };
  const active = pref.saved.find((f) => f.name === pref.active);
  const usable = active && !check(active.where).length ? (active.where as IRCond[]) : undefined;
  return {
    saved: pref.saved.map((f) => ({ name: f.name, ok: !check(f.where).length })),
    active: usable ? pref.active : undefined,
    where: usable,
    /** Saves a filter, refusing conditions the contract or the role does not allow. */
    save: async (name: string, where: IRCond[]): Promise<Problem[]> => {
      const problems = check(where);
      if (problems.length) return problems;
      const n = plain(name);
      if (!n) return [{ path: "name", code: "schema", message: "name the filter" }];
      await setPref((p) => ({ ...p, saved: [...p.saved.filter((f) => f.name !== n), { name: n, where }].slice(-20), active: n }));
      return [];
    },
    remove: (name: string) => setPref((p) => ({ ...p, saved: p.saved.filter((f) => f.name !== name), active: p.active === name ? undefined : p.active })),
    activate: (name: string | null) => setPref((p) => ({ ...p, active: name ?? undefined })),
    /** The host's rows that the active filter keeps (all of them when none is active). */
    apply: <R extends Row>(rows: R[]): R[] => {
      if (!usable) return rows;
      const key = own(b.manifest.resources, resource)?.key ?? "id";
      const kept = runIR({ scan: resource, where: usable, select: [key], limit: rows.length || 1 }, () => rows, { manifest: b.manifest, today: b.today });
      const ids = new Set(kept.rows.map((r) => String(r[key])));
      return rows.filter((r) => ids.has(String(r[key])));
    },
  };
}

/** A host default the user sets for themselves (landing page, default period): a short string, number or boolean. */
export function useDefault<T extends string | number | boolean>(name: string, fallback: T): [T, (v: T) => Promise<void>] {
  const [pref, setPref] = usePreference("defaults");
  const v = own(pref, name);
  const value = (typeof v === typeof fallback ? v : fallback) as T;
  return [value, (next: T) => setPref((p) => ({ ...p, [name]: next }))];
}

/** Bisque's own chrome for this user: density, text size, motion and a colour-blind-safe palette. */
export function DisplaySettings() {
  const { locale } = useBisque();
  const [d, setD] = usePreference("display");
  const [, force] = useState(0);
  const options = useMemo(
    () =>
      [
        ["density", ["comfortable", "compact"]],
        ["text", ["normal", "large"]],
        ["motion", ["full", "reduced"]],
        ["palette", ["host", "colorblind"]],
      ] as const,
    [],
  );
  return (
    <div className="bq-display">
      {options.map(([k, vals]) => (
        <label key={k}>
          <span>{t(locale, `display_${k}`)}</span>
          <select
            value={d[k]}
            onChange={async (e) => {
              // Read now: a controlled select is reset before the async update runs.
              const v = e.target.value;
              await setD((cur) => ({ ...cur, [k]: v }));
              force((x) => x + 1);
            }}
          >
            {vals.map((v) => (
              <option key={v} value={v}>
                {t(locale, `display_${v}`)}
              </option>
            ))}
          </select>
        </label>
      ))}
    </div>
  );
}
