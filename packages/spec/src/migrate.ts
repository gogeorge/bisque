import type { ContractDiff } from "@bisque/contract";
import type { Draft } from "./schema";

/**
 * Applies `renamedFrom` renames to a saved artifact without a model (issue
 * I13). Rewrites field references in the query and every column name that
 * was a field. Returns null when nothing changed.
 */
export function migrateDraft(d: Draft, renames: ContractDiff["renames"]): Draft | null {
  if (!Object.keys(renames).length) return null;
  const scan = d.body.data.scan;
  const rename = (name: string): string => {
    const [res, f] = name.includes(".") ? [name.slice(0, name.indexOf(".")), name.slice(name.indexOf(".") + 1)] : [scan, name];
    const to = renames[res]?.[f];
    if (!to) return name;
    return name.includes(".") ? `${res}.${to}` : to;
  };
  let changed = false;
  const walk = (v: unknown, key?: string): unknown => {
    if (typeof v === "string" && key && FIELD_KEYS.has(key)) {
      const r = rename(v);
      if (r !== v) changed = true;
      return r;
    }
    if (Array.isArray(v)) {
      // where conditions and orderBy keys: the first element is a field.
      if ((key === "cond" || key === "order") && typeof v[0] === "string") {
        const r = rename(v[0]);
        if (r !== v[0]) changed = true;
        return [r, ...v.slice(1).map((x) => walk(x))];
      }
      const childKey = key === "where" ? "cond" : key === "orderBy" ? "order" : key === "groupBy" || key === "select" || key === "y" || key === "ratio" ? "field" : undefined;
      return v.map((x) => walk(x, childKey));
    }
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    return v;
  };
  const body = walk(d.body) as Draft["body"];
  return changed ? { ...d, body } : null;
}

const FIELD_KEYS = new Set([
  "share",
  "running",
  "change",
  "pctChange",
  "field",
  "on",
  "sum",
  "avg",
  "min",
  "max",
  "count",
  "countDistinct",
  "source",
  "target",
  "value",
  "x",
  "y",
  "series",
  "rowKey",
]);
