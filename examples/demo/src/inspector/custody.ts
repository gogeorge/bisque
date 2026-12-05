import { sharedFieldKeys, type ContractManifest } from "@crasi/bisque-contract";

export type CustodyHit = { path: string; value: string; field: string };
export type CustodyReport = {
  /** Record values found in parts of the request the user did not type. Should always be empty. */
  leaked: CustodyHit[];
  /** Record values inside the prompt or history: the user's own disclosure (§3.4). */
  typed: CustodyHit[];
  /** Numbers in the draft under revision that also occur in records: a limit or threshold usually matches by chance. */
  possible: CustodyHit[];
  /** Shared lookup values sent, by field (P1 exception a). */
  shared: Record<string, number>;
  /** How many distinct record values were checked: text, then numbers. */
  checked: { text: number; numbers: number };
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
export function recordText(store: object, m: ContractManifest): Map<string, string> {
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

/**
 * Numeric values of the host's records, by `resource.field`. Skipped because
 * they turn up in any request by chance: whole numbers under 100, round
 * hundreds, and anything that reads as a year.
 */
export function recordNumbers(store: object, m: ContractManifest): Map<string, string> {
  const out = new Map<string, string>();
  for (const [resource, r] of Object.entries(m.resources)) {
    for (const [field, f] of Object.entries(r.fields)) {
      if (f.type !== "number") continue;
      for (const row of rowsOf(store, resource)) {
        const v = row[field];
        if (typeof v === "number" && isDistinctive(v)) out.set(String(v), `${resource}.${field}`);
      }
    }
  }
  return out;
}

function isDistinctive(n: number): boolean {
  const abs = Math.abs(n);
  if (!Number.isFinite(n) || abs < 1) return false;
  if (!Number.isInteger(n)) return true;
  return abs >= 100 && abs % 100 !== 0 && !(abs >= 1900 && abs <= 2100);
}

/** Whole tokens only, so a number inside a hash, an id, a date or a version does not match. */
const NUMBER_TOKEN = /(?<![\w.-])\d+(?:\.\d+)?(?![\w-]|\.\d)/g;

const WORD_CHAR = /[\p{L}\p{N}_]/u;

/** Not part of a longer token, so a random id that begins with a real one (p_08 in p_086b…) does not match. */
function includesWhole(text: string, value: string): boolean {
  for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + 1)) {
    const before = text[at - 1];
    const after = text[at + value.length];
    if (!(before && WORD_CHAR.test(before)) && !(after && WORD_CHAR.test(after))) return true;
  }
  return false;
}

/**
 * Checks one conductor-bound request body for host record values (the H3
 * check, live). `records` holds the rows by resource, derived ones included.
 */
export function scanCustody(request: unknown, records: object, m: ContractManifest): CustodyReport {
  const text = recordText(records, m);
  const numbers = recordNumbers(records, m);
  const report: CustodyReport = { leaked: [], typed: [], possible: [], shared: {}, checked: { text: text.size, numbers: numbers.size } };
  const typedByUser = (path: string) => /^(prompt|history\.)/.test(path);
  const hitNumber = (value: string, path: string) => {
    const field = numbers.get(value);
    if (!field) return;
    const hit = { path, value, field };
    if (typedByUser(path)) report.typed.push(hit);
    else if (path.startsWith("current.")) report.possible.push(hit);
    else report.leaked.push(hit);
  };
  const walk = (v: unknown, path: string) => {
    if (typeof v === "number") hitNumber(String(v), path);
    else if (typeof v === "string") {
      for (const [value, field] of text) {
        if (!includesWhole(v, value)) continue;
        const hit = { path, value, field };
        if (typedByUser(path)) report.typed.push(hit);
        else report.leaked.push(hit);
      }
      for (const token of v.match(NUMBER_TOKEN) ?? []) hitNumber(token, path);
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, path ? `${path}.${i}` : String(i)));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k);
  };
  walk(request, "");
  const { sharedValues } = (request ?? {}) as { sharedValues?: Record<string, unknown[]> };
  for (const [k, list] of Object.entries(sharedValues ?? {})) report.shared[k] = Array.isArray(list) ? list.length : 0;
  return report;
}
