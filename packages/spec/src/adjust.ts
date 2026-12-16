import { MAX_ROWS } from "@bisquejs/core";
import type { ContractManifest } from "@bisquejs/contract";
import { measureOf } from "@bisquejs/ir";
import { isBoard, type ComponentName, type Draft, type Spec } from "./schema";

/**
 * The Adjust panel (issue I8): small edits generated from the spec itself and
 * applied without a model call. Each control maps to one path in the spec.
 */
export type Adjustable =
  | { id: string; label: string; type: "number"; value: number; min: number; max: number; step?: number }
  | { id: string; label: string; type: "select"; value: string; options: { value: string; label: string }[] };

const COMPONENT_LABEL: Record<ComponentName, string> = {
  sankey: "Sankey",
  bar: "Bar chart",
  line: "Line chart",
  area: "Area chart",
  table: "Table",
  kpi: "Number",
  grid: "Editable grid",
  actionTable: "Action table",
  pie: "Pie chart",
  scatter: "Scatter plot",
  heatmap: "Heatmap",
  funnel: "Funnel",
  waterfall: "Waterfall",
  gauge: "Gauge",
};

/** Components a spec can switch to without changing its query. */
export function compatibleComponents(spec: Spec): ComponentName[] {
  if (spec.component === "grid" || spec.component === "actionTable" || spec.component === "gauge") return [spec.component];
  // Steps that regroup change the columns, so the query alone no longer says what fits.
  if (spec.steps?.some((x) => "group" in x)) return [spec.component];
  const groups = spec.data.groupBy?.length ?? 0;
  const measures = spec.data.measures?.length ?? 0;
  if (!measures) return ["table"];
  if (groups === 0) return ["kpi", "table"];
  if (groups === 1) return ["bar", "line", "area", "pie", "funnel", "waterfall", ...(measures > 1 ? (["scatter"] as const) : []), "table"];
  return ["sankey", "bar", "heatmap", ...(measures > 1 ? (["scatter"] as const) : []), "table"];
}

export function adjustables(d: Draft, m: ContractManifest): Adjustable[] {
  // A board is refined by asking; its cards have no one-click controls.
  if (isBoard(d.body)) return [];
  const s = d.body;
  const out: Adjustable[] = [];
  const comps = compatibleComponents(s);
  if (comps.length > 1) out.push({ id: "component", label: "Show as", type: "select", value: s.component, options: comps.map((c) => ({ value: c, label: COMPONENT_LABEL[c] })) });
  if (s.component === "sankey") {
    out.push({ id: "otherBucket", label: "Top targets", type: "number", value: s.otherBucket?.maxTargets ?? 12, min: 2, max: 50 });
    out.push({
      id: "sankeyLabel",
      label: "Labels",
      type: "select",
      value: s.encode.label ?? "value",
      options: [
        { value: "value", label: "Values" },
        { value: "share-of-source", label: "Share of source" },
        { value: "share-of-total", label: "Share of total" },
      ],
    });
  }
  if (s.component === "bar") {
    out.push({ id: "otherBucket", label: "Top categories", type: "number", value: s.otherBucket?.maxCategories ?? 12, min: 2, max: 50 });
    if (s.encode.series)
      out.push({
        id: "stacked",
        label: "Bars",
        type: "select",
        value: s.encode.stacked ? "stacked" : "grouped",
        options: [
          { value: "stacked", label: "Stacked" },
          { value: "grouped", label: "Side by side" },
        ],
      });
  }
  const cap = Math.min(m.resources[s.data.scan]?.cap ?? MAX_ROWS, MAX_ROWS);
  out.push({ id: "limit", label: "Rows at most", type: "number", value: s.data.limit, min: 1, max: cap });
  if (s.data.orderBy?.length)
    out.push({
      id: "order",
      label: "Order",
      type: "select",
      value: s.data.orderBy[0][1],
      options: [
        { value: "desc", label: "Highest first" },
        { value: "asc", label: "Lowest first" },
      ],
    });
  return out;
}

/** Applies one Adjust control. The result must still pass host validation. */
export function applyAdjustment(d: Draft, id: string, value: string | number): Draft {
  if (isBoard(d.body)) return d;
  const s = structuredClone(d.body) as Spec;
  switch (id) {
    case "component":
      return { ...d, body: switchComponent(s, value as ComponentName) };
    case "otherBucket":
      if (s.component === "sankey") s.otherBucket = { maxTargets: Number(value) };
      if (s.component === "bar") s.otherBucket = { maxCategories: Number(value) };
      break;
    case "sankeyLabel":
      if (s.component === "sankey") s.encode.label = value as "value";
      break;
    case "stacked":
      if (s.component === "bar") s.encode.stacked = value === "stacked";
      break;
    case "limit":
      s.data.limit = Math.max(1, Math.floor(Number(value)));
      break;
    case "order":
      if (s.data.orderBy?.length) s.data.orderBy[0] = [s.data.orderBy[0][0], value as "asc" | "desc"];
      break;
  }
  return { ...d, body: s };
}

/** Re-encodes the same query for another component. */
export function switchComponent(s: Spec, to: ComponentName): Spec {
  if (s.component === to) return s;
  const groups = s.data.groupBy ?? [];
  const measures = (s.data.measures ?? []).map((x) => measureOf(x).as);
  const keepHighlight = ["table", "kpi", "bar", "pie", "scatter", "funnel", "waterfall"].includes(to);
  const base = {
    title: s.title,
    data: s.data,
    params: s.params,
    onClick: s.onClick,
    combine: s.combine,
    derive: s.derive,
    steps: s.steps,
    ...(keepHighlight ? { highlight: s.highlight } : {}),
  };
  const value = measures[0];
  switch (to) {
    case "sankey":
      return { component: "sankey", ...base, encode: { source: groups[0], target: groups[1], value }, otherBucket: { maxTargets: 12 } };
    case "bar":
      return { component: "bar", ...base, encode: { x: groups[0], y: value, ...(groups[1] ? { series: groups[1], stacked: true } : {}) } };
    case "line":
    case "area":
      return { component: to, ...base, encode: { x: groups[0], y: measures.length > 1 ? measures : value, ...(groups[1] ? { series: groups[1] } : {}) } };
    case "kpi":
      return { component: "kpi", ...base, encode: { value } };
    case "table":
      return { component: "table", ...base, encode: { columns: [...groups, ...measures, ...(s.data.select ?? [])].map((field) => ({ field })) } };
    case "pie":
      return { component: "pie", ...base, encode: { label: groups[0], value } };
    case "funnel":
      return { component: "funnel", ...base, encode: { stage: groups[0], value } };
    case "waterfall":
      return { component: "waterfall", ...base, encode: { x: groups[0], value } };
    case "heatmap":
      return { component: "heatmap", ...base, encode: { x: groups[0], y: groups[1], value } };
    case "scatter":
      return { component: "scatter", ...base, encode: { x: measures[0], y: measures[1], ...(groups[0] ? { label: groups[0] } : {}) } };
    default:
      return s;
  }
}
