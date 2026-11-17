import type { IR, Row } from "@bisque/ir";

/**
 * Whether a proposal's numbers are right, not only whether it is valid. The
 * case's reference query runs on the same data as the proposal, and the
 * proposal is correct when every checked column of the reference has a
 * column in the proposal's result with exactly the same values, as a
 * multiset: names, row order and extra columns do not matter, the numbers
 * do (execution accuracy, as text-to-SQL benchmarks such as BIRD and
 * Spider measure it).
 */
export type ReferenceAnswer = {
  ir: IR;
  /** Reference columns that must appear; default every column. Leave out keys a proposal may name differently (ids vs names). */
  check?: string[];
};

/** A value as compared: numbers to 6 significant digits, so 0.1 + 0.2 equals 0.3; everything else as text. */
const norm = (v: unknown) => (typeof v === "number" ? (Number.isFinite(v) ? Number(v.toPrecision(6)).toString() : String(v)) : v == null ? "∅" : String(v));
const bag = (rows: Row[], col: string) =>
  rows
    .map((r) => norm(r[col]))
    .sort()
    .join("\u0001");

export function answerMatches(reference: Row[], proposal: Row[], check?: string[]): { ok: boolean; why?: string } {
  if (reference.length !== proposal.length) return { ok: false, why: `${proposal.length} rows, expected ${reference.length}` };
  const columns = check ?? Object.keys(reference[0] ?? {});
  const theirs = new Map(Object.keys(proposal[0] ?? {}).map((c) => [c, bag(proposal, c)]));
  const used = new Set<string>();
  for (const col of columns) {
    const want = bag(reference, col);
    const hit = [...theirs].find(([c, b]) => b === want && !used.has(c));
    if (!hit) return { ok: false, why: `no column has the values of ${col}` };
    used.add(hit[0]);
  }
  return { ok: true };
}
