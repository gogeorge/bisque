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
    if (typeof v === "string" && key && (FIELD_KEYS.has(key) || ((key === "value" || key === "label") && (parent === "encode" || parent === "from") && !ENCODE_WORDS.has(v))))
      return rename(v, scan);
    if (Array.isArray(v)) {
      // Conditions and order keys: the first element is a field.
      if ((key === "cond" || key === "order") && typeof v[0] === "string") return [rename(v[0], scan), ...v.slice(1).map((x) => walk(x, scan))];
      const childKey = COND_LISTS.has(key ?? "") ? "cond" : key === "orderBy" || key === "sort" ? "order" : FIELD_LISTS.has(key ?? "") ? "field" : undefined;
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

/** Keys whose string value names a field or an output column. `value` and `label` count only inside `encode` (and a select's `from`). */
const FIELD_KEYS = new Set([
  "field",
  "on",
  "sum",
  "avg",
  "min",
  "max",
  "count",
  "countDistinct",
  "percentile",
  "stddev",
  "source",
  "target",
  "x",
  "y",
  "series",
  "size",
  "stage",
  "rowKey",
  "col",
  "of",
  "order",
  "along",
  "into",
  "daysSince",
  "daysUntil",
]);
/** Lists of conditions, at any depth: each item is a comparison or an any/all group. */
const COND_LISTS = new Set(["where", "having", "filter", "when", "any", "all", "cond"]);
/** Lists of field names. */
const FIELD_LISTS = new Set(["groupBy", "select", "y", "on", "by", "partition", "cols"]);
/** Encode values that are options, not columns. */
const ENCODE_WORDS = new Set(["share-of-source", "share-of-total"]);
