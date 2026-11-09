import type { ContractModel, ResourceModel } from "./model";
import { options } from "./model";

/**
 * The model's side of a turn, as a form: the choices a model makes when it
 * answers "revenue by account this month" (which resource, grouped how,
 * measured how, drawn as what). `toDraft` writes them as the declarative
 * spec a model would send back, which the page then runs through the host's
 * real validator.
 */

export const COMPONENTS = [
  { value: "bar", label: "Bar chart" },
  { value: "line", label: "Line chart" },
  { value: "table", label: "Table" },
  { value: "kpi", label: "Single number" },
  { value: "sankey", label: "Flow (sankey)" },
] as const;
export type Component = (typeof COMPONENTS)[number]["value"];

export type ViewModel = {
  prompt: string;
  title: string;
  component: Component;
  resource: string;
  /** A column of the resource, or "target.field" through a link. */
  groupBy: string;
  /** Second grouping: series for charts, the target for a flow, a column for a table. */
  splitBy: string;
  /** "count", or "sum:field" / "avg:field". */
  measure: string;
  /** Filter on the page's context (this month), when the resource has a field of that name. */
  useContext: boolean;
  filterField: string;
  filterValue: string;
  slot: string;
  limit: number;
};

export type Choice = { value: string; label: string };

const nice = (s: string) => s.replace(/_/g, " ");
const labelOf = (r: ResourceModel | undefined, field: string) => {
  const f = r?.fields.find((x) => x.name === field);
  return f?.label.trim() || nice(field);
};

/** What a view can group by: the resource's own non-numeric fields, and the text fields of what it links to. */
export function groupChoices(m: ContractModel, resource: string): Choice[] {
  const r = m.resources.find((x) => x.name === resource);
  if (!r) return [];
  const own = r.fields.filter((f) => ["text", "choice", "month", "date", "yesno"].includes(f.type)).map((f) => ({ value: f.name, label: labelOf(r, f.name) }));
  const seen = new Set<string>();
  const linked = r.fields
    .filter((f) => f.type === "link" && f.to && !seen.has(f.to) && seen.add(f.to))
    .flatMap((f) => {
      const t = m.resources.find((x) => x.name === f.to);
      return (t?.fields ?? [])
        .filter((x) => x.type === "text" || x.type === "choice")
        .map((x) => ({ value: `${f.to}.${x.name}`, label: `${labelOf(t, x.name)} (from ${t?.label.trim() || f.to})` }));
    });
  return [...linked, ...own];
}

export function measureChoices(m: ContractModel, resource: string): Choice[] {
  const r = m.resources.find((x) => x.name === resource);
  const nums = (r?.fields ?? []).filter((f) => f.type === "number");
  return [
    { value: "count", label: `Number of ${r?.label.trim() || resource}` },
    ...nums.flatMap((f) => [
      { value: `sum:${f.name}`, label: `Total ${labelOf(r, f.name)}` },
      { value: `avg:${f.name}`, label: `Average ${labelOf(r, f.name)}` },
    ]),
  ];
}

/** Choice fields the view can filter on, with their options. */
export function filterChoices(m: ContractModel, resource: string): (Choice & { options: string[] })[] {
  const r = m.resources.find((x) => x.name === resource);
  return (r?.fields ?? []).filter((f) => f.type === "choice").map((f) => ({ value: f.name, label: labelOf(r, f.name), options: options(f.options) }));
}

/** The context key a slot passes that the resource can filter on directly (orders.month = the month in view). */
export function contextFilter(m: ContractModel, v: Pick<ViewModel, "resource" | "slot">): string | null {
  const r = m.resources.find((x) => x.name === v.resource);
  const slot = m.slots.find((s) => s.name === v.slot);
  return slot?.context.find((c) => m.context.some((x) => x.name === c) && r?.fields.some((f) => f.name === c)) ?? null;
}

const measureOf = (measure: string) => {
  const [agg, field] = measure.split(":");
  return agg === "count" || !field ? { count: "id", as: "count" } : { [agg]: field, as: field };
};

export function measureLabel(m: ContractModel, v: ViewModel): string {
  return measureChoices(m, v.resource).find((c) => c.value === v.measure)?.label ?? v.measure;
}

export function autoTitle(m: ContractModel, v: ViewModel): string {
  const what = measureLabel(m, v);
  if (v.component === "kpi") return what;
  const by =
    groupChoices(m, v.resource)
      .find((c) => c.value === v.groupBy)
      ?.label.replace(/ \(from .*\)$/, "") ?? nice(v.groupBy);
  return `${what} by ${by}`;
}

/** The spec a model would answer with, before the host checks it. */
export function toDraft(m: ContractModel, v: ViewModel): unknown {
  const measure = measureOf(v.measure);
  const value = measure.as;
  const groups = v.component === "kpi" ? [] : [v.groupBy, ...(v.splitBy && v.splitBy !== v.groupBy ? [v.splitBy] : [])].filter(Boolean);
  const joins = [...new Set(groups.filter((g) => g.includes(".")).map((g) => g.split(".")[0]))].map((to) => {
    const r = m.resources.find((x) => x.name === v.resource);
    return { on: r?.fields.find((f) => f.type === "link" && f.to === to)?.name ?? `${to}_id`, to };
  });
  const ctx = v.useContext ? contextFilter(m, v) : null;
  const where: unknown[] = [];
  if (ctx) where.push([ctx, "=", { param: ctx }]);
  if (v.filterField && v.filterValue) where.push([v.filterField, "=", v.filterValue]);
  const sortByGroup = v.component === "line";
  const data = {
    scan: v.resource,
    ...(joins.length ? { join: joins } : {}),
    ...(where.length ? { where } : {}),
    ...(groups.length ? { groupBy: groups } : {}),
    measures: [measure],
    ...(groups.length ? { orderBy: [sortByGroup ? [groups[0], "asc"] : [value, "desc"]] } : {}),
    limit: v.component === "kpi" ? 1 : Math.max(1, Math.min(200, v.limit)),
  };
  const encode =
    v.component === "kpi"
      ? { value }
      : v.component === "table"
        ? { columns: [...groups.map((g) => ({ field: g })), { field: value, format: "number" }] }
        : v.component === "sankey"
          ? { source: groups[0], target: groups[1] ?? groups[0], value, label: "share-of-source" }
          : { x: groups[0], y: value, ...(groups[1] ? { series: groups[1] } : {}) };
  return {
    kind: "spec",
    body: {
      component: v.component,
      title: { en: v.title.trim() || autoTitle(m, v) },
      data,
      encode,
      ...(ctx ? { params: { [ctx]: { bind: `host.context.${ctx}` } } } : {}),
    },
    manifest: { reads: [v.resource, ...joins.map((j) => j.to)], acts: [] },
    placement: { slot: v.slot },
  };
}

/** A sensible first view for any contract: the busiest resource, grouped by what it links to. */
export function defaultView(m: ContractModel): ViewModel {
  const r = [...m.resources].sort((a, b) => b.fields.filter((f) => f.type === "link").length - a.fields.filter((f) => f.type === "link").length)[0];
  const resource = r?.name ?? "";
  const groups = groupChoices(m, resource);
  const measures = measureChoices(m, resource);
  const slot = m.slots[0]?.name ?? "";
  const v: ViewModel = {
    prompt: "",
    title: "",
    component: "bar",
    resource,
    groupBy: groups[0]?.value ?? "",
    splitBy: "",
    measure: measures.find((x) => x.value.startsWith("sum:"))?.value ?? "count",
    useContext: true,
    filterField: "",
    filterValue: "",
    slot,
    limit: 20,
  };
  return { ...v, prompt: `${autoTitle(m, v)}${contextFilter(m, v) ? " this month" : ""}` };
}

/** Starting points for the Fernhill sample; each is kept only if the current contract still has what it uses. */
export const FERNHILL_PRESETS: ViewModel[] = [
  {
    prompt: "Revenue by account this month",
    title: "Revenue by account",
    component: "bar",
    resource: "orders",
    groupBy: "accounts.name",
    splitBy: "",
    measure: "sum:revenue",
    useContext: true,
    filterField: "",
    filterValue: "",
    slot: "home.main",
    limit: 20,
  },
  {
    prompt: "Which products does each account buy?",
    title: "Accounts → products",
    component: "sankey",
    resource: "orders",
    groupBy: "accounts.name",
    splitBy: "products.name",
    measure: "sum:revenue",
    useContext: true,
    filterField: "",
    filterValue: "",
    slot: "home.main",
    limit: 100,
  },
  {
    prompt: "Top three products by units",
    title: "Top products by units",
    component: "table",
    resource: "orders",
    groupBy: "products.name",
    splitBy: "",
    measure: "sum:units",
    useContext: true,
    filterField: "",
    filterValue: "",
    slot: "home.main",
    limit: 3,
  },
  {
    prompt: "How many accounts do we have in each region?",
    title: "Accounts by region",
    component: "bar",
    resource: "accounts",
    groupBy: "region",
    splitBy: "",
    measure: "count",
    useContext: false,
    filterField: "",
    filterValue: "",
    slot: "home.main",
    limit: 10,
  },
];

export function presetsFor(m: ContractModel): ViewModel[] {
  return FERNHILL_PRESETS.filter(
    (p) =>
      m.slots.some((s) => s.name === p.slot) &&
      groupChoices(m, p.resource).some((c) => c.value === p.groupBy) &&
      (!p.splitBy || groupChoices(m, p.resource).some((c) => c.value === p.splitBy)) &&
      measureChoices(m, p.resource).some((c) => c.value === p.measure),
  );
}
