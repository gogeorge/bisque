import type { ContractManifest } from "@bisquejs/contract";
import { isLeaf, type IR, type IRCondition, type Row } from "./schema";

/**
 * Symbolic `match` filters (issue I2). The model writes the user's words —
 * `["key_accounts.name", "match", ["Metro", "TABAC"]]` — and the host
 * resolves them against its own values, locally. Nothing about the
 * resolution goes back to the model except the bucketed diagnostics.
 */
export type MatchResolution = {
  field: string;
  literal: string;
  status: "exact" | "unique" | "ambiguous" | "unmatched";
  /** Values the literal resolved to (one), or could mean (several). Shown to the user as chips. */
  values: string[];
};

export function normalize(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

export function resolveMatches(ir: IR, src: (r: string) => Row[], m: ContractManifest): { ir: IR; resolution: MatchResolution[] } {
  // match sits only at the top of the query's own where (the validator refuses it elsewhere).
  if (!ir.where?.some((c) => isLeaf(c) && c[1] === "match")) return { ir, resolution: [] };
  const resolution: MatchResolution[] = [];
  const where = ir.where.map((c): IRCondition => {
    if (!isLeaf(c) || c[1] !== "match") return c;
    const name = c[0].includes(".") ? c[0] : `${ir.scan}.${c[0]}`;
    const dot = name.indexOf(".");
    const [resource, field] = [name.slice(0, dot), name.slice(dot + 1)];
    if (!m.resources[resource]) return c;
    const known = [
      ...new Set(
        src(resource)
          .map((r) => r[field])
          .filter((v) => v != null)
          .map(String),
      ),
    ];
    const lits = (Array.isArray(c[2]) ? c[2] : [c[2]]).map(String);
    const chosen: string[] = [];
    for (const lit of lits) {
      const n = normalize(lit);
      const exact = known.filter((k) => normalize(k) === n);
      if (exact.length) {
        chosen.push(...exact);
        resolution.push({ field: c[0], literal: lit, status: "exact", values: exact });
        continue;
      }
      const partial = known.filter((k) => normalize(k).includes(n));
      if (partial.length === 1) {
        chosen.push(partial[0]);
        resolution.push({ field: c[0], literal: lit, status: "unique", values: partial });
      } else {
        // Ambiguous names match nothing until the user picks a chip.
        resolution.push({ field: c[0], literal: lit, status: partial.length ? "ambiguous" : "unmatched", values: partial.slice(0, 8) });
      }
    }
    return [c[0], "in", chosen];
  });
  return { ir: { ...ir, where }, resolution };
}

/** Replace one ambiguous literal with the value the user picked. */
export function pickMatch(ir: IR, field: string, literal: string, value: string): IR {
  return {
    ...ir,
    where: ir.where?.map((c) => {
      if (!isLeaf(c) || c[0] !== field || c[1] !== "match") return c;
      const lits = Array.isArray(c[2]) ? c[2] : [c[2]];
      return [c[0], "match", lits.map((l) => (l === literal ? value : l))];
    }),
  };
}
