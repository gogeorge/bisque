import { own } from "@bisque/core";
import type { ContractManifest } from "@bisque/contract";
import type { IR, IRCond, Row } from "./schema";

/**
 * Symbolic `match` filters (issue I2). The model writes the user's words —
 * `["key_accounts.name", "match", ["Alder", "Brightway"]]` — and the host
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

/**
 * Names containing `n`, best tier first: those that start with it, then those
 * with a word that starts with it, then any. A later tier is used only when
 * the earlier ones find nothing, so "ald" means "Alder", not "Alder" or
 * "Valdero", and "bri" means "Brightway" even when "Upbright" exists.
 */
function closest(known: string[], n: string): string[] {
  const norm = known.map((k) => [k, normalize(k)] as const);
  const contains = norm.filter(([, k]) => k.includes(n));
  const starts = contains.filter(([, k]) => k.startsWith(n));
  if (starts.length) return starts.map(([k]) => k);
  const wordStarts = contains.filter(([, k]) => k.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(n)));
  return (wordStarts.length ? wordStarts : contains).map(([k]) => k);
}

export function resolveMatches(ir: IR, src: (r: string) => Row[], m: ContractManifest): { ir: IR; resolution: MatchResolution[] } {
  if (!ir.where?.some((c) => c[1] === "match")) return { ir, resolution: [] };
  const resolution: MatchResolution[] = [];
  const where = ir.where.map((c): IRCond => {
    if (c[1] !== "match") return c;
    const name = c[0].includes(".") ? c[0] : `${ir.scan}.${c[0]}`;
    const dot = name.indexOf(".");
    const [resource, field] = [name.slice(0, dot), name.slice(dot + 1)];
    if (!own(m.resources, resource)) return c;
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
      const partial = closest(known, n);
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
      if (c[0] !== field || c[1] !== "match") return c;
      const lits = Array.isArray(c[2]) ? c[2] : [c[2]];
      return [c[0], "match", lits.map((l) => (l === literal ? value : l))];
    }),
  };
}
