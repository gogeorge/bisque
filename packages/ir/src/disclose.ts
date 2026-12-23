import { problem, type Problem } from "@bisquejs/core";
import { DEFAULT_DISCLOSE_MIN, type ContractManifest } from "@bisquejs/contract";
import { isLeaf, measureOf, type IR, type IRCondition } from "./schema";

/**
 * Aggregate-only fields (`disclose` in the contract): people may see them as
 * a total, an average or a count over enough records, never one record's
 * value. min, max and percentile are refused because each can return a value
 * that belongs to one record, and filters are refused because "who earns more
 * than X" answers with names.
 *
 * What this does not stop: someone who may run any query can subtract two
 * allowed totals whose groups differ by one record. A field that must resist
 * that does not belong in the contract.
 */
const ALLOWED = ["sum", "avg", "count"];

function split(scan: string, name: string): [string, string] {
  const dot = name.indexOf(".");
  return dot < 0 ? [scan, name] : [name.slice(0, dot), name.slice(dot + 1)];
}

/**
 * The records a measure over `field` must have behind it, or null when the
 * field is not aggregate-only. `per` is the qualified column whose distinct
 * values count as records. A joined resource always counts by its key: ten
 * order lines of one product are one product's cost ten times over.
 */
export function guardOf(m: ContractManifest, scan: string, field: string): { min: number; per: string | null } | null {
  const [resource, f] = split(scan, field);
  const r = m.resources[resource];
  if (r?.fields[f]?.disclose !== "aggregate") return null;
  const per = r.discloseOver?.per ?? (resource === scan ? undefined : (r.key ?? "id"));
  return { min: r.discloseOver?.min ?? DEFAULT_DISCLOSE_MIN, per: per ? `${resource}.${per}` : null };
}

/** Every use of an aggregate-only field that would show, or depend on, one record's value. */
export function disclosureProblems(ir: IR, m: ContractManifest): Problem[] {
  const out: Problem[] = [];
  const guarded = (name: string) => name !== "*" && guardOf(m, ir.scan, name) !== null;
  const refuse = (path: string, name: string, how: string) =>
    out.push(problem(path, "aggregate_only", `${name} is aggregate only: it cannot be ${how}; use it as a sum, avg or count measure`));
  const conds = (list: readonly IRCondition[] | undefined, path: string) => {
    const walk = (c: IRCondition, p: string) => {
      if (isLeaf(c)) {
        if (guarded(c[0])) refuse(`${p}.0`, c[0], "used in a filter");
        return;
      }
      const key = "any" in c ? "any" : "all";
      (c as Record<string, IRCondition[]>)[key].forEach((x, i) => walk(x, `${p}.${key}.${i}`));
    };
    list?.forEach((c, i) => walk(c, `${path}.${i}`));
  };
  ir.select?.forEach((s, i) => guarded(s) && refuse(`select.${i}`, s, "listed"));
  ir.groupBy?.forEach((g, i) => guarded(g) && refuse(`groupBy.${i}`, g, "grouped by"));
  conds(ir.where, "where");
  ir.measures?.forEach((raw, i) => {
    const { agg, field, where } = measureOf(raw);
    if (guarded(field) && !ALLOWED.includes(agg)) refuse(`measures.${i}.${agg}`, field, `read with ${agg}, which can return one record's value`);
    conds(where, `measures.${i}.where`);
  });
  return out;
}
