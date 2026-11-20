import { z } from "zod";
import { bucketCount, bucketShare, COUNT_BUCKETS } from "@bisque/core";
import type { QueryResult } from "@bisque/ir";
import type { Spec } from "./schema";

/**
 * Render diagnostics (issue I1, §6.8): the shape of a preview, never its
 * values. This is the only thing derived from records that crosses to the
 * conductor (P1 exception b), so the schema is strict: buckets, rounded
 * shares, fixed error codes, and column names taken from the spec.
 */
export const RENDER_ERRORS = ["empty", "too_many_categories", "all_null", "unresolved_names", "ambiguous_names", "component_error"] as const;

const Bucket = z.enum(COUNT_BUCKETS);
const ColumnName = z
  .string()
  .regex(/^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/i)
  .max(80);

export const DiagnosticsSchema = z
  .object({
    proposal: z.string().max(64),
    valid: z.boolean(),
    rows: Bucket,
    distinct: z.record(ColumnName, Bucket),
    nullShare: z.record(ColumnName, z.number().min(0).max(1).multipleOf(0.1)),
    otherBucket: z.enum(["applied", "not needed", "not set"]),
    truncated: z.boolean(),
    renderErrors: z.array(z.enum(RENDER_ERRORS)).max(RENDER_ERRORS.length),
  })
  .strict();
export type Diagnostics = z.infer<typeof DiagnosticsSchema>;

function categorical(spec: Spec): string[] {
  switch (spec.component) {
    case "sankey":
      return [spec.encode.source, spec.encode.target];
    case "bar":
    case "line":
    case "area":
      return [spec.encode.x, ...(spec.encode.series ? [spec.encode.series] : [])];
    case "pie":
      return [spec.encode.label];
    case "heatmap":
      return [spec.encode.x, spec.encode.y];
    case "scatter":
      return spec.encode.series ? [spec.encode.series] : [];
    default:
      return spec.data.groupBy ?? [];
  }
}

function numeric(spec: Spec): string[] {
  switch (spec.component) {
    case "sankey":
      return [spec.encode.value];
    case "bar":
    case "line":
    case "area":
      return Array.isArray(spec.encode.y) ? spec.encode.y : [spec.encode.y];
    case "kpi":
      return [spec.encode.value];
    case "pie":
    case "heatmap":
      return [spec.encode.value];
    case "scatter":
      return [spec.encode.x, spec.encode.y];
    case "stats":
      return spec.encode.items.map((x) => x.value);
    default:
      return (spec.data.measures ?? []).map((m) => m.as);
  }
}

export function renderDiagnostics(proposal: string, spec: Spec, res: QueryResult, opts: { valid: boolean; renderError?: boolean }): Diagnostics {
  const distinct: Record<string, (typeof COUNT_BUCKETS)[number]> = {};
  const counts: Record<string, number> = {};
  for (const col of categorical(spec)) {
    counts[col] = new Set(res.rows.map((r) => String(r[col]))).size;
    distinct[col] = bucketCount(counts[col]);
  }
  const nullShare: Record<string, number> = {};
  for (const col of numeric(spec)) nullShare[col] = res.rows.length ? bucketShare(res.rows.filter((r) => r[col] == null).length / res.rows.length) : 0;
  const errors = new Set<(typeof RENDER_ERRORS)[number]>();
  if (res.total === 0) errors.add("empty");
  if (Object.values(nullShare).some((s) => s === 1) && res.rows.length) errors.add("all_null");
  if (res.resolution.some((r) => r.status === "unmatched")) errors.add("unresolved_names");
  if (res.resolution.some((r) => r.status === "ambiguous")) errors.add("ambiguous_names");
  if (opts.renderError) errors.add("component_error");
  let otherBucket: Diagnostics["otherBucket"] = "not set";
  const cap =
    spec.component === "sankey"
      ? spec.otherBucket?.maxTargets
      : spec.component === "bar"
        ? spec.otherBucket?.maxCategories
        : spec.component === "pie"
          ? (spec.otherBucket?.maxSlices ?? 8)
          : undefined;
  const bucketCol = spec.component === "sankey" ? spec.encode.target : spec.component === "bar" ? spec.encode.x : spec.component === "pie" ? spec.encode.label : undefined;
  if (cap && bucketCol) otherBucket = counts[bucketCol] > cap ? "applied" : "not needed";
  else if (bucketCol && counts[bucketCol] > 50) errors.add("too_many_categories");
  return {
    proposal,
    valid: opts.valid,
    rows: bucketCount(res.total),
    distinct,
    nullShare,
    otherBucket,
    truncated: res.truncated,
    renderErrors: [...errors],
  };
}

/** Whether diagnostics justify the one repair turn (and what to tell the model). */
export function repairReason(d: Diagnostics): string | null {
  const reasons: string[] = [];
  if (d.renderErrors.includes("empty")) reasons.push("the query returned no rows on the user's data; check filters and that the month or names exist");
  if (d.renderErrors.includes("all_null")) reasons.push("the measure is empty for every row; it may be the wrong field");
  if (d.renderErrors.includes("too_many_categories")) reasons.push("there are more than 50 categories; add otherBucket or a tighter filter");
  if (d.renderErrors.includes("component_error")) reasons.push("the component failed to render this data shape");
  return reasons.length ? reasons.join("; ") : null;
}
