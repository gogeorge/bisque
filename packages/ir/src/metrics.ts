import { own, problem, type Problem } from "@bisque/core";
import { isRatio, type AggregateMetric, type ContractManifest } from "@bisque/contract";
import type { IRCompute } from "./compute";
import type { IR, IRCond, IRMeasure } from "./schema";

/** Which output column holds which metric, for labels and formats. */
export type MetricColumns = Record<string, { metric: string; part?: "numerator" | "denominator" }>;

/**
 * Replaces each `{ metric, as }` in a query with what the contract defines
 * it as: an ordinary measure (with the metric's own filter as the measure's
 * `where`), or for a ratio two such measures and a ratio column named `as`.
 * Every validator and executor runs this first, so a metric means the same
 * in the browser, on the server and in SQL. A query without metric
 * references comes back as it was.
 */
export function expandMetrics(ir: IR, m: ContractManifest): { ir: IR; problems: Problem[]; columns: MetricColumns } {
  const columns: MetricColumns = {};
  if (!(ir.measures ?? []).some((x) => "metric" in x)) return { ir, problems: [], columns };
  const problems: Problem[] = [];
  const inScope = new Set([ir.scan, ...(ir.join ?? []).map((j) => j.to)]);
  const qualify = (resource: string, field: string) => (field === "*" || resource === ir.scan ? field : `${resource}.${field}`);
  const measures: IRMeasure[] = [];
  const ratios: IRCompute[] = [];

  const aggregate = (def: AggregateMetric, as: string, path: string): IRMeasure | null => {
    if (!inScope.has(def.resource)) {
      problems.push(problem(path, "unknown_field", `this metric counts ${def.resource}, which the query does not read; scan or join ${def.resource}`));
      return null;
    }
    const where = (def.where ?? []).map((c) => [qualify(def.resource, c[0]), ...c.slice(1)] as IRCond);
    return { [def.agg]: qualify(def.resource, def.field), as, ...(where.length ? { where } : {}) } as IRMeasure;
  };

  (ir.measures ?? []).forEach((raw, i) => {
    if (!("metric" in raw)) return void measures.push(raw);
    const path = `measures.${i}.metric`;
    const def = own(m.metrics, raw.metric);
    if (!def) {
      const known = Object.keys(m.metrics ?? {});
      return void problems.push(problem(path, "unknown_field", `"${raw.metric}" is not a metric (metrics: ${known.join(", ") || "none"})`));
    }
    columns[raw.as] = { metric: raw.metric };
    if (!isRatio(def)) {
      const x = aggregate(def, raw.as, path);
      if (x) measures.push(x);
      return;
    }
    // A ratio is worked out per row from its two parts, which stay in the result as their own columns.
    const [num, den] = def.ratio.map((n) => own(m.metrics, n));
    if (!num || !den || isRatio(num) || isRatio(den)) return void problems.push(problem(path, "schema", `${raw.metric} is not a ratio of two aggregate metrics`));
    const [a, b] = [`${raw.as}_numerator`, `${raw.as}_denominator`];
    const x = aggregate(num, a, path);
    const y = aggregate(den, b, path);
    if (!x || !y) return;
    measures.push(x, y);
    columns[a] = { metric: def.ratio[0], part: "numerator" };
    columns[b] = { metric: def.ratio[1], part: "denominator" };
    ratios.push({ ratio: [a, b], as: raw.as, ...(def.percent ? { percent: true } : {}) });
  });
  // Ratios come first among the calculated columns, so the query's own may build on them.
  const compute = [...ratios, ...(ir.compute ?? [])];
  return { ir: { ...ir, measures, ...(compute.length ? { compute } : {}) }, problems, columns };
}
