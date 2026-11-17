import { own, problem, type Problem } from "@bisque/core";
import type { FieldDescriptor } from "./manifest";

/**
 * Metrics: the host's own definition of a number, written once in the
 * contract and used by name in every view ("net sales" is the sum of value
 * excluding returns, for everyone, whoever asks and however they phrase it).
 * Without them each view re-derives the number from fields, and two views
 * of "sales" can quietly disagree.
 *
 * A metric is an aggregate of one field of one resource, optionally over the
 * rows that pass a fixed filter, or the ratio of two such metrics. Filters
 * hold literal values only, so a metric means the same on every page.
 */
export const METRIC_AGGREGATES = ["sum", "avg", "min", "max", "count", "countDistinct"] as const;
export type MetricAggregate = (typeof METRIC_AGGREGATES)[number];

type Lit = string | number | boolean | null;
export type MetricFilter = [string, "=" | "!=" | "<" | "<=" | ">" | ">=", Lit] | [string, "in" | "notIn", Lit[]] | [string, "isNull" | "notNull"];

type MetricCommon = {
  /** What people call it, in the default locale: "net sales". */
  label: string;
  describe?: string;
  format?: "number" | "money" | "percent";
  unit?: string;
};
export type AggregateMetric = MetricCommon & {
  resource: string;
  agg: MetricAggregate;
  /** A field of `resource`; `"*"` with count, for rows. */
  field: string;
  /** Only the rows that pass every filter count toward it. */
  where?: MetricFilter[];
};
export type RatioMetric = MetricCommon & {
  /** Two aggregate metrics of the same resource: the first divided by the second. */
  ratio: [string, string];
  /** ×100, shown as a percentage. */
  percent?: boolean;
};
export type MetricInput = AggregateMetric | RatioMetric;
/** Metrics are plain data, so the manifest holds them as declared. */
export type MetricManifest = MetricInput;

export const isRatio = (m: MetricInput): m is RatioMetric => "ratio" in m;

const NAME = /^[a-z][a-z0-9_]*$/;
const OPS = ["=", "!=", "<", "<=", ">", ">=", "in", "notIn", "isNull", "notNull"];
const lit = (v: unknown) => v === null || ["string", "number", "boolean"].includes(typeof v);

/** Whether every metric names real resources and fields, with aggregates and filters that fit them. */
export function metricProblems(metrics: Record<string, MetricInput> | undefined, resources: Record<string, { fields: Record<string, FieldDescriptor> }>): Problem[] {
  const out: Problem[] = [];
  for (const [name, d] of Object.entries(metrics ?? {})) {
    const at = `metrics.${name}`;
    if (!NAME.test(name)) out.push(problem(at, "schema", "metric names are lower_snake_case"));
    if (typeof d.label !== "string" || !d.label.trim() || d.label.length > 60) out.push(problem(`${at}.label`, "schema", "a metric has a label of up to 60 characters"));
    if (d.format !== undefined && !["number", "money", "percent"].includes(d.format)) out.push(problem(`${at}.format`, "schema", "format is number, money or percent"));
    if (isRatio(d)) {
      if (!Array.isArray(d.ratio) || d.ratio.length !== 2) {
        out.push(problem(`${at}.ratio`, "schema", "ratio names two metrics"));
        continue;
      }
      const parts = d.ratio.map((n) => own(metrics, n));
      d.ratio.forEach((n, i) => {
        const part = parts[i];
        if (!part) out.push(problem(`${at}.ratio.${i}`, "unknown_field", `"${n}" is not a metric`));
        else if (isRatio(part)) out.push(problem(`${at}.ratio.${i}`, "schema", `${n} is a ratio itself; a ratio divides two aggregate metrics`));
      });
      const [a, b] = parts as (AggregateMetric | undefined)[];
      if (a && b && !isRatio(a) && !isRatio(b) && a.resource !== b.resource)
        out.push(problem(`${at}.ratio`, "schema", `both parts come from one resource (${a.resource} and ${b.resource} differ)`));
      continue;
    }
    const res = own(resources, d.resource);
    if (!res) {
      out.push(problem(`${at}.resource`, "unknown_resource", `"${d.resource}" is not a resource`));
      continue;
    }
    if (!(METRIC_AGGREGATES as readonly string[]).includes(d.agg)) out.push(problem(`${at}.agg`, "schema", `agg is one of ${METRIC_AGGREGATES.join(", ")}`));
    if (d.field === "*") {
      if (d.agg !== "count") out.push(problem(`${at}.field`, "schema", '"*" counts rows; it goes with count'));
    } else {
      const f = own(res.fields, d.field);
      if (!f) out.push(problem(`${at}.field`, "unknown_field", `"${d.field}" is not a field of ${d.resource}`));
      else if ((d.agg === "sum" || d.agg === "avg") && f.type !== "number") out.push(problem(`${at}.field`, "type", `${d.agg} needs a number field; ${d.field} is ${f.type}`));
    }
    (d.where ?? []).forEach((c, i) => {
      const p = `${at}.where.${i}`;
      if (!Array.isArray(c) || typeof c[0] !== "string" || !OPS.includes(c[1] as string)) return void out.push(problem(p, "schema", "a filter is [field, op, value]"));
      if (!own(res.fields, c[0])) out.push(problem(`${p}.0`, "unknown_field", `"${c[0]}" is not a field of ${d.resource}`));
      if (c[1] === "isNull" || c[1] === "notNull") return;
      const v = (c as unknown[])[2];
      const list = c[1] === "in" || c[1] === "notIn";
      if (list ? !Array.isArray(v) || !v.every(lit) : !lit(v))
        out.push(problem(`${p}.2`, "schema", list ? `${c[1]} takes a list of plain values` : "a metric's filter compares with one plain value"));
    });
  }
  return out;
}

/** "sum of value_ron where status != returned", for the review sheet and the model's reference. */
export function metricDefinition(name: string, metrics: Record<string, MetricInput>): string {
  const d = own(metrics, name);
  if (!d) return name;
  if (isRatio(d)) return `${d.ratio[0]} ÷ ${d.ratio[1]}${d.percent ? " × 100" : ""}`;
  const what = d.agg === "count" && d.field === "*" ? `count of ${d.resource}` : `${d.agg} of ${d.resource}.${d.field}`;
  const where = (d.where ?? []).map((c) => (c.length === 2 ? `${c[0]} ${c[1] === "isNull" ? "is empty" : "is set"}` : `${c[0]} ${c[1]} ${JSON.stringify(c[2])}`));
  return `${what}${where.length ? ` where ${where.join(" and ")}` : ""}`;
}
