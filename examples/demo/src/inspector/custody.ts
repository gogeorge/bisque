import { sharedFieldKeys, type ContractManifest } from "@bisque/contract";

export type CustodyHit = { path: string; value: string; field: string };
export type CustodyReport = {
  /** Record values found in parts of the request the user did not type. Should always be empty. */
  leaked: CustodyHit[];
  /** Record values inside the prompt or history: the user's own disclosure (§3.4). */
  typed: CustodyHit[];
  /** Shared lookup values sent, by field (P1 exception a). */
  shared: Record<string, number>;
  /** How many distinct record values were checked. */
  checked: number;
};

/** Dates, months and numbers written as text say nothing about a record on their own. */
const GENERIC = /^(\d{4}-\d{2}(-\d{2})?([T ][\d:.]+Z?)?|[\d\s.,%+-]+)$/;

const rowsOf = (store: object, resource: string): Record<string, unknown>[] => {
  const rows = (store as Record<string, unknown>)[resource];
  return Array.isArray(rows) ? rows : [];
};

/**
 * Text values of the host's records, by `resource.field`: every declared
 * string field except the ones the host marks `values: "share"`. Skipped:
 * short values (ids, codes), dates and numbers, and any value that is also a
 * shared value (a code equal to a shared name may travel as that name).
 */
export function recordValues(store: object, m: ContractManifest): Map<string, string> {
  const sharedKeys = sharedFieldKeys(m);
  const sharedValues = new Set<string>();
  for (const key of sharedKeys) {
    const [resource, field] = key.split(".");
    for (const row of rowsOf(store, resource)) if (row[field] != null) sharedValues.add(String(row[field]));
  }
  const out = new Map<string, string>();
  for (const [resource, r] of Object.entries(m.resources)) {
    for (const [field, f] of Object.entries(r.fields)) {
      if (f.type !== "string" || sharedKeys.includes(`${resource}.${field}`)) continue;
      for (const row of rowsOf(store, resource)) {
        const v = row[field];
        if (typeof v === "string" && v.length >= 4 && !GENERIC.test(v) && !sharedValues.has(v)) out.set(v, `${resource}.${field}`);
      }
    }
  }
  return out;
}

/** Checks one conductor-bound request body for host record values (the H3 check, live). */
export function scanCustody(request: unknown, store: object, m: ContractManifest): CustodyReport {
  const values = recordValues(store, m);
  const report: CustodyReport = { leaked: [], typed: [], shared: {}, checked: values.size };
  const walk = (v: unknown, path: string) => {
    if (typeof v === "string") {
      for (const [value, field] of values) {
        if (!v.includes(value)) continue;
        const hit = { path, value, field };
        if (/^(prompt|history\.)/.test(path)) report.typed.push(hit);
        else report.leaked.push(hit);
      }
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, path ? `${path}.${i}` : String(i)));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k);
  };
  walk(request, "");
  const { sharedValues } = (request ?? {}) as { sharedValues?: Record<string, unknown[]> };
  for (const [k, list] of Object.entries(sharedValues ?? {})) report.shared[k] = Array.isArray(list) ? list.length : 0;
  return report;
}
