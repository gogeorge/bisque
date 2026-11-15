import { z } from "zod";
import type { Row } from "./schema";

/**
 * Calculated columns, worked out from the query's output rows after ordering
 * and the limit: what the user sees is what they are computed over, the same
 * way in every executor. Each names its inputs, all output number columns
 * (or earlier calculated ones); there are no formulas, only these five shapes.
 *
 * - ratio: one column divided by another (×100 with `percent`)
 * - share: a value's percentage of the column's total over the rows shown
 * - running: the running total down the rows
 * - change: the difference from the row before (null on the first row)
 * - pctChange: the percentage change from the row before
 */
const Name = z
  .string()
  .regex(/^[a-z_][a-z0-9_]*$/i)
  .max(40);
export const Compute = z.union([
  z.object({ ratio: z.tuple([z.string(), z.string()]), as: Name, percent: z.boolean().optional() }).strict(),
  z.object({ share: z.string(), as: Name }).strict(),
  z.object({ running: z.string(), as: Name }).strict(),
  z.object({ change: z.string(), as: Name }).strict(),
  z.object({ pctChange: z.string(), as: Name }).strict(),
]);
export type IRCompute = z.infer<typeof Compute>;
export type ComputeKind = "ratio" | "share" | "running" | "change" | "pctChange";

export function computeOf(c: IRCompute): { kind: ComputeKind; inputs: string[]; as: string; percent: boolean } {
  if ("ratio" in c) return { kind: "ratio", inputs: [...c.ratio], as: c.as, percent: !!c.percent };
  const kind = (["share", "running", "change", "pctChange"] as const).find((k) => k in c)!;
  return { kind, inputs: [(c as Record<string, string>)[kind]], as: c.as, percent: kind === "share" || kind === "pctChange" };
}

const clean = (n: number) => Math.round(n * 1e6) / 1e6;
const asNumber = (v: unknown) => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);

/** Adds each calculated column to every row, in order, so a later one may use an earlier one. */
export function applyCompute(rows: Row[], compute: IRCompute[] | undefined): Row[] {
  if (!compute?.length) return rows;
  const out = rows.map((r) => ({ ...r }));
  for (const raw of compute) {
    const { kind, inputs, as, percent } = computeOf(raw);
    const [a, b] = inputs;
    if (kind === "ratio") {
      for (const r of out) {
        const [x, y] = [asNumber(r[a]), asNumber(r[b])];
        r[as] = x === null || y === null || y === 0 ? null : clean((x / y) * (percent ? 100 : 1));
      }
    } else if (kind === "share") {
      const total = out.reduce((s, r) => s + (asNumber(r[a]) ?? 0), 0);
      for (const r of out) {
        const x = asNumber(r[a]);
        r[as] = x === null || total === 0 ? null : clean((x / total) * 100);
      }
    } else if (kind === "running") {
      let acc = 0;
      for (const r of out) {
        acc += asNumber(r[a]) ?? 0;
        r[as] = clean(acc);
      }
    } else {
      let prev: number | null = null;
      for (const r of out) {
        const x = asNumber(r[a]);
        r[as] = x === null || prev === null ? null : kind === "change" ? clean(x - prev) : prev === 0 ? null : clean(((x - prev) / Math.abs(prev)) * 100);
        prev = x;
      }
    }
  }
  return out;
}
