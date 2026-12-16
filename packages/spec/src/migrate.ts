import type { ContractDiff } from "@bisquejs/contract";
import type { Draft } from "./schema";

/**
 * Applies `renamedFrom` renames to a saved artifact without a model (issue
 * I13). Rewrites field references in every query (a board's views and
 * merged queries each read from their own resource) and every column name
 * that was a field. Returns null when nothing changed.
 */
export function migrateDraft(d: Draft, renames: ContractDiff["renames"]): Draft | null {
  if (!Object.keys(renames).length) return null;
  let changed = false;
  const rename = (name: string, scan: string): string => {
    const [res, f] = name.includes(".") ? [name.slice(0, name.indexOf(".")), name.slice(name.indexOf(".") + 1)] : [scan, name];
    const to = renames[res]?.[f];
    if (!to) return name;
    changed = true;
    return name.includes(".") ? `${res}.${to}` : to;
  };
  const scanOf = (v: Record<string, unknown>): string | undefined => {
    if (typeof v.scan === "string") return v.scan;
    const data = v.data as Record<string, unknown> | undefined;
    return data && typeof data.scan === "string" ? data.scan : undefined;
  };
  const walk = (v: unknown, scan: string, key?: string, parent?: string): unknown => {
    if (typeof v === "string" && key && (FIELD_KEYS.has(key) || (key === "value" && parent === "encode"))) return rename(v, scan);
    if (Array.isArray(v)) {
      // where conditions and orderBy keys: the first element is a field.
      if ((key === "cond" || key === "order") && typeof v[0] === "string") return [rename(v[0], scan), ...v.slice(1).map((x) => walk(x, scan))];
      const childKey = key === "where" ? "cond" : key === "orderBy" ? "order" : key === "groupBy" || key === "select" || key === "y" || key === "on" ? "field" : undefined;
      return v.map((x) => walk(x, scan, childKey));
    }
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      const here = scanOf(o) ?? scan;
      // bucket maps field names (as keys) to periods.
      if (key === "bucket") return Object.fromEntries(Object.entries(o).map(([k, x]) => [rename(k, here), x]));
      return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, walk(x, here, k, key)]));
    }
    return v;
  };
  const body = walk(d.body, "") as Draft["body"];
  return changed ? { ...d, body } : null;
}

/** Keys whose string value names a field or an output column. `value` counts only inside `encode`. */
const FIELD_KEYS = new Set(["field", "on", "sum", "avg", "min", "max", "count", "countDistinct", "source", "target", "x", "series", "rowKey", "col", "daysSince", "daysUntil"]);
