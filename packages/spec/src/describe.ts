import { own } from "@bisque/core";
import type { ContractManifest } from "@bisque/contract";
import { fieldLabel, resourceLabel } from "@bisque/contract";
import { computeOf, measureOf, type IR, type IRCond, type IRScalar } from "@bisque/ir";
import type { Draft, Spec } from "./schema";
import { invoked } from "./validate";

/**
 * The plain-language card text (Fig. 8b), generated from the spec by code.
 * The model never writes descriptions (Invariant 4), so what the card says
 * cannot drift from what the chart does.
 *
 * Templates are English in v1; other locales get the spec's own localized
 * title and English sentences.
 */
export type Description = {
  title: string;
  /** "Sum of sales value (RON) in October 2026, from each key account to each product." */
  lines: string[];
  reads: string[];
  changes: string[];
  placed: string;
  /**
   * Choices a reader can check without knowing how queries work: the number
   * it adds up and the ones it does not, the date that picks the period, and
   * whether it uses the app's own definitions. People miss wrong answers
   * that look right; naming the alternative is what lets them notice.
   */
  checks: string[];
};

export type DescribeOptions = {
  locale?: string;
  /** Current values of host context, so "in the month being viewed" can become "in October 2026". */
  context?: Record<string, unknown>;
  /** Current param values (control defaults if absent). */
  params?: Record<string, unknown>;
};

export function localize(text: Record<string, string> | undefined, locale: string, fallback: string): string {
  if (!text) return "";
  return text[locale] ?? text[fallback] ?? Object.values(text)[0] ?? "";
}

type Ctx = { m: ContractManifest; spec: Spec; opts: DescribeOptions; locale: string };

function columnLabel(c: Ctx, col: string): string {
  const ir = c.spec.data;
  for (const raw of ir.measures ?? []) {
    const x = measureOf(raw);
    if (x.as === col) return measurePhrase(c, x, true);
  }
  const calc = col.includes(".") ? undefined : ir.compute?.find((x) => x.as === col);
  if (calc) {
    const { kind, inputs } = computeOf(calc);
    return `${COMPUTE_WORDS[kind]} ${inputs.map((x) => columnLabel(c, x)).join(kind === "ratio" ? " per " : ", ")}`;
  }
  const b = col.includes(".") ? undefined : ir.bucket?.find((x) => x.as === col);
  if (b) return `${b.by} of ${columnLabel(c, b.field)}`;
  const [res, f] = col.includes(".") ? [col.slice(0, col.indexOf(".")), col.slice(col.indexOf(".") + 1)] : [ir.scan, col];
  return fieldLabel(c.m, res, f);
}

function fieldOf(c: Ctx, name: string): { res: string; f: string } {
  return name.includes(".") ? { res: name.slice(0, name.indexOf(".")), f: name.slice(name.indexOf(".") + 1) } : { res: c.spec.data.scan, f: name };
}

type MeasureParts = ReturnType<typeof measureOf>;

/** A measure in words: the host's name for a metric, otherwise the aggregate, with a measure's own filter after it. */
function measurePhrase(c: Ctx, x: MeasureParts, short = false): string {
  if (x.agg === "metric") {
    const label = own(c.m.metrics, x.field)?.label ?? x.field.replace(/_/g, " ");
    // Said to be the app's own definition, so the user knows it is the same number everywhere.
    return short ? label : `${capitalize(label)} (as the app defines it)`;
  }
  const base = aggregatePhrase(c, x.agg, x.field, short);
  const only = (x.where ?? []).map((w) => filterPhrase(c, w, new Set()).replace(/^(where|for|in) /, "")).filter(Boolean);
  return only.length ? `${base}, counting only ${only.join(" and ")}` : base;
}

function aggregatePhrase(c: Ctx, agg: string, field: string, short = false): string {
  if (agg === "count" && field === "*") return short ? `number of ${resourceLabel(c.m, c.spec.data.scan)}` : `Number of ${resourceLabel(c.m, c.spec.data.scan)}`;
  const { res, f } = fieldOf(c, field);
  const label = fieldLabel(c.m, res, f);
  const isDate = ["date", "datetime"].includes(c.m.resources[res]?.fields[f]?.type ?? "");
  const words: Record<string, string> = {
    sum: short ? label : `Sum of ${label}`,
    avg: `${short ? "average" : "Average"} ${label}`,
    count: `${short ? "number" : "Number"} of ${label}`,
    countDistinct: `${short ? "number" : "Number"} of distinct ${label}`,
    min: `${short ? (isDate ? "earliest" : "lowest") : isDate ? "Earliest" : "Lowest"} ${label}`,
    max: `${short ? (isDate ? "latest" : "highest") : isDate ? "Latest" : "Highest"} ${label}`,
  };
  return words[agg];
}

const MONTH = /^\d{4}-\d{2}(-01)?$/;
/** A date, or an ISO date-time whose date part is shown (2026-06-10T09:00:00Z). */
const DATE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

function formatValue(v: unknown, locale: string): string {
  if (typeof v === "string" && MONTH.test(v)) return new Date(`${v.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString(locale, { month: "long", year: "numeric", timeZone: "UTC" });
  if (typeof v === "string" && DATE.test(v))
    return new Date(`${v.slice(0, 10)}T00:00:00Z`).toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  if (Array.isArray(v)) return v.map((x) => formatValue(x, locale)).join(", ");
  return String(v);
}

function scalarText(c: Ctx, v: IRScalar): { text: string; follows?: string } {
  if (v && typeof v === "object" && "param" in v) {
    const p = c.spec.params?.[v.param];
    if (p && "bind" in p) {
      const key = p.bind.slice("host.context.".length);
      const cur = c.opts.context?.[key];
      const follows = c.m.context[key]?.label ?? `the ${key} you are viewing`;
      return { text: cur !== undefined ? formatValue(cur, c.locale) : `the ${key} being viewed`, follows };
    }
    const cur = c.opts.params?.[v.param] ?? (p && "default" in p ? p.default : undefined);
    return { text: cur !== undefined ? `${formatValue(cur, c.locale)} (adjustable)` : `the chosen ${v.param}` };
  }
  if (v && typeof v === "object" && "today" in v) {
    return { text: v.today === 0 ? "today" : v.today > 0 ? `${v.today} days from today` : `${-v.today} days ago` };
  }
  return { text: formatValue(v, c.locale) };
}

function filterPhrase(c: Ctx, cond: IRCond, follows: Set<string>): string {
  const [field, op] = cond;
  const { res, f } = fieldOf(c, field);
  const label = fieldLabel(c.m, res, f);
  if (op === "isNull") return `where ${label} is empty`;
  if (op === "notNull") return `where ${label} is set`;
  const raw = cond[2]!;
  const vals = (Array.isArray(raw) ? raw : [raw]).map((x) => {
    const t = scalarText(c, x);
    if (t.follows) follows.add(t.follows);
    return t.text;
  });
  const isMonth = f === "month";
  switch (op) {
    case "=":
      return isMonth ? `in ${vals[0]}` : `where ${label} is ${vals[0]}`;
    case "!=":
      return `where ${label} is not ${vals[0]}`;
    case "in":
      return `where ${label} is ${vals.join(", ")}`;
    case "notIn":
      return `excluding ${label} ${vals.join(", ")}`;
    case "match":
      return `for ${vals.join(", ")}`;
    case "<": {
      const today = Array.isArray(raw) ? undefined : raw;
      if (today && typeof today === "object" && "today" in today && today.today < 0) return `where ${label} is more than ${-today.today} days ago`;
      return `where ${label} is before ${vals[0]}`.replace(/before (\d+(\.\d+)?)$/, "below $1");
    }
    case "<=": {
      const today = Array.isArray(raw) ? undefined : raw;
      if (today && typeof today === "object" && "today" in today && today.today >= 0) return `with ${label} within the next ${today.today} days`;
      return `where ${label} is at most ${vals[0]}`;
    }
    case ">":
      return `where ${label} is above ${vals[0]}`;
    case ">=": {
      const today = Array.isArray(raw) ? undefined : raw;
      if (today && typeof today === "object" && "today" in today && today.today <= 0) return `in the last ${-today.today} days`;
      return `where ${label} is at least ${vals[0]}`;
    }
  }
  return "";
}

function groupingPhrase(c: Ctx): string {
  const s = c.spec;
  const L = (col: string) => columnLabel(c, col);
  switch (s.component) {
    case "sankey":
      return `from each ${L(s.encode.source)} to each ${L(s.encode.target)}`;
    case "bar":
      return `by ${L(s.encode.x)}${s.encode.series ? `, split by ${L(s.encode.series)}` : ""}`;
    case "line":
    case "area":
      return `over ${L(s.encode.x)}${s.encode.series ? `, one line per ${L(s.encode.series)}` : ""}`;
    case "kpi":
    case "stats":
    case "form":
      return "";
    case "pie":
      return `as shares by ${L(s.encode.label)}`;
    case "scatter":
      return `${L(s.encode.y)} against ${L(s.encode.x)}${s.encode.label ? `, one point per ${L(s.encode.label)}` : ""}${s.encode.series ? `, coloured by ${L(s.encode.series)}` : ""}`;
    case "heatmap":
      return `by ${L(s.encode.x)} and ${L(s.encode.y)}, each cell shaded by ${L(s.encode.value)}`;
    default: {
      const g = withoutKeys(c, s.data.groupBy ?? []);
      return g.length
        ? `one row per ${g.map(L).join(" and ")}`
        : `listing ${withoutKeys(c, s.data.select ?? [])
            .map(L)
            .join(", ")}`;
    }
  }
}

/** Drops key columns (`products.id`) that ride along beside a readable column of the same resource. */
function withoutKeys(c: Ctx, cols: string[]): string[] {
  const resOf = (col: string) => fieldOf(c, col).res;
  const isKey = (col: string) => {
    const { res, f } = fieldOf(c, col);
    return f === (c.m.resources[res]?.key ?? "id");
  };
  return cols.filter((col) => !isKey(col) || !cols.some((o) => o !== col && resOf(o) === resOf(col) && !isKey(o)));
}

function headline(c: Ctx, follows: Set<string>): string {
  const ir: IR = c.spec.data;
  const measures = (ir.measures ?? []).map((raw) => measurePhrase(c, measureOf(raw)));
  const lead = measures.length
    ? [measures[0], ...measures.slice(1).map((x) => x.charAt(0).toLowerCase() + x.slice(1))].join(" and ")
    : `${resourceLabel(c.m, ir.scan).replace(/^./, (x) => x.toUpperCase())}`;
  const filters = (ir.where ?? []).map((w) => filterPhrase(c, w, follows)).filter(Boolean);
  // "Sum of pieces of stock lots with expiry date within…": name what is filtered when a measure leads.
  if (measures.length && filters.length && /^(with|where) /.test(filters[0])) filters[0] = `of ${resourceLabel(c.m, ir.scan)} ${filters[0]}`;
  const grouping = groupingPhrase(c);
  return `${[lead, ...filters].join(" ")}${grouping ? `, ${grouping}` : ""}.`;
}

function placedText(m: ContractManifest, d: Draft, locale: string): string {
  const slot = m.slots[d.placement.slot];
  const where = slot?.label ?? d.placement.slot;
  return d.placement.label ? `${where} as “${localize(d.placement.label, locale, m.defaultLocale)}”` : where;
}

function intentLabel(m: ContractManifest, name: string, locale: string): string {
  const l = m.intents[name]?.label;
  if (!l) return name;
  return typeof l === "string" ? l : localize(l, locale, m.defaultLocale);
}

export function describeDraft(d: Draft, m: ContractManifest, opts: DescribeOptions = {}): Description {
  const locale = opts.locale ?? m.defaultLocale;
  const spec = d.body;
  const c: Ctx = { m, spec, opts, locale };
  const follows = new Set<string>();
  const lines =
    spec.component === "form"
      ? [
          `A form that calls ${intentLabel(m, spec.encode.intent, locale)}${spec.encode.fields
            .filter((f) => f.options)
            .map((f) => `, choosing ${localize(f.label, locale, m.defaultLocale)} from ${resourceLabel(m, spec.data.scan)}`)
            .join("")}.`,
        ]
      : [headline(c, follows)];
  const ir = spec.data;
  if (spec.component === "sankey" && spec.encode.label === "share-of-source")
    lines.push(`Each flow is labelled with its share of the ${columnLabel(c, spec.encode.source)}'s total.`);
  if (spec.component === "sankey" && spec.otherBucket)
    lines.push(`${capitalize(plural(columnLabel(c, spec.encode.target)))} after the top ${spec.otherBucket.maxTargets} are grouped as Other.`);
  if (spec.component === "pie" && spec.otherBucket)
    lines.push(`${capitalize(plural(columnLabel(c, spec.encode.label)))} after the top ${spec.otherBucket.maxSlices} are grouped as Other.`);
  if (spec.component === "table" && spec.encode.totals) lines.push("Ends with a total row.");
  if (spec.component === "table" || spec.component === "grid" || spec.component === "actionTable")
    for (const col of spec.encode.columns) {
      for (const h of col.highlight ?? []) lines.push(`Marks ${columnLabel(c, col.field)} ${HIGHLIGHT_WORDS[h.op]} ${formatValue(h.value, locale)} as ${h.tone}.`);
      if (col.bar) lines.push(`Shows ${columnLabel(c, col.field)} as bars too.`);
    }
  if (spec.component === "bar" && spec.otherBucket)
    lines.push(`${capitalize(plural(columnLabel(c, spec.encode.x)))} after the top ${spec.otherBucket.maxCategories} are grouped as Other.`);
  const order = ir.orderBy?.[0];
  if (order && ir.limit <= 50 && spec.component !== "sankey") lines.push(`Top ${ir.limit} by ${columnLabel(c, order[0])}${order[1] === "asc" ? ", lowest first" : ""}.`);
  const targets: [string, number][] =
    spec.component === "bar" || spec.component === "line" || spec.component === "area" || spec.component === "kpi"
      ? spec.encode.target
        ? [[spec.component === "kpi" ? columnLabel(c, spec.encode.value) : "", spec.encode.target.value]]
        : []
      : spec.component === "stats"
        ? spec.encode.items.filter((x) => x.target).map((x) => [columnLabel(c, x.value), x.target!.value])
        : [];
  for (const [what, value] of targets)
    lines.push(what ? `Compares ${what} with a target of ${value.toLocaleString(locale)}.` : `Shows a target line at ${value.toLocaleString(locale)}.`);
  const cmp = spec.component === "kpi" || spec.component === "stats" ? spec.encode.compare : undefined;
  if (cmp) {
    const { res, f } = fieldOf(c, cmp.field);
    lines.push(
      `Compares with the previous ${cmp.by}, from the same filters with ${fieldLabel(m, res, f)} moved back a ${cmp.by}${cmp.better === "down" ? "; a fall shows as good" : ""}.`,
    );
  }
  for (const x of ir.compute ?? []) {
    const { kind } = computeOf(x);
    const what = columnLabel(c, x.as).trim();
    lines.push(
      kind === "share"
        ? `Adds each row's ${what.replace(/^share of /, "share of the ")} shown.`
        : kind === "change" || kind === "pctChange"
          ? `Adds the ${what} from the row before.`
          : `Adds the ${what}.`,
    );
  }
  for (const [, p] of Object.entries(spec.params ?? {})) if (!("bind" in p)) lines.push(`Adjustable: ${localize(p.label, locale, m.defaultLocale)}.`);
  for (const f of follows) lines.push(`Follows ${f}.`);
  if (spec.onClick) {
    const n = m.navigation[spec.onClick.navigate];
    lines.push(`Click an item to ${n?.describe ? n.describe.charAt(0).toLowerCase() + n.describe.slice(1) : `open ${spec.onClick.navigate}`}.`);
  }
  const changes: string[] = [];
  if (spec.component === "actionTable") {
    const i = m.intents[spec.encode.action.intent];
    changes.push(`${intentLabel(m, spec.encode.action.intent, locale)} for each selected row${i?.policy === "confirm" ? " (asks you first)" : ""}`);
  }
  if (spec.component === "form") {
    const i = m.intents[spec.encode.intent];
    changes.push(`Submitting calls ${intentLabel(m, spec.encode.intent, locale)}${i?.policy === "confirm" ? " (asks you first)" : ""}`);
  }
  if (spec.component === "grid")
    for (const col of spec.encode.columns)
      if (col.edit) {
        const i = m.intents[col.edit.intent];
        changes.push(`Editing ${columnLabel(c, col.field)} calls ${intentLabel(m, col.edit.intent, locale)}${i?.policy === "confirm" ? " (asks you first)" : ""}`);
      }
  return {
    title: localize(spec.title, locale, m.defaultLocale),
    lines,
    reads: d.manifest.reads.map((r) => resourceLabel(m, r)),
    changes: changes.length ? changes : invoked(spec).intents.length ? invoked(spec).intents.map((i) => intentLabel(m, i, locale)) : [],
    placed: placedText(m, d, locale),
    checks: spec.component === "form" ? [] : checkLines(c),
  };
}

const sameMeasure = (a: { agg: string; field: string; where?: unknown }, b: { agg: string; field: string; where?: unknown }) =>
  a.agg === b.agg && a.field === b.field && JSON.stringify(a.where ?? []) === JSON.stringify(b.where ?? []);

function checkLines(c: Ctx): string[] {
  const { m } = c;
  const ir = c.spec.data;
  const out: string[] = [];
  const raw = (ir.measures ?? []).map(measureOf).filter((x) => x.agg !== "metric");
  const used = new Set(raw.map((x) => x.field));
  // 1. The number it adds up, and its siblings it does not ("pieces, not sales value").
  for (const x of raw) {
    if (x.field === "*" || x.agg === "count" || x.agg === "countDistinct") continue;
    const { res, f } = fieldOf(c, x.field);
    const fields = m.resources[res]?.fields ?? {};
    if (fields[f]?.type !== "number") continue;
    const others = Object.entries(fields)
      .filter(([k, d]) => d.type === "number" && !d.ref && k !== f && !used.has(res === ir.scan ? k : `${res}.${k}`))
      .map(([k]) => fieldLabel(m, res, k));
    if (others.length && others.length <= 3)
      out.push(`${x.agg === "sum" ? "Adds up" : x.agg === "avg" ? "Averages" : "Uses"} ${fieldLabel(m, res, f)}, not ${others.join(" or ")}.`);
  }
  // 2. The date that picks the period, when the data has another.
  for (const w of ir.where ?? []) {
    if (w.length !== 3) continue;
    const { res, f } = fieldOf(c, w[0]);
    const fields = m.resources[res]?.fields ?? {};
    const datey = (k: string) => ["date", "datetime"].includes(fields[k]?.type ?? "") || k === "month" || k.endsWith("_month");
    if (!datey(f)) continue;
    const others = Object.keys(fields).filter((k) => k !== f && datey(k));
    if (others.length && others.length <= 3) out.push(`Uses ${fieldLabel(m, res, f)} to pick the period, not ${others.map((k) => fieldLabel(m, res, k)).join(" or ")}.`);
  }
  // 3. A number worked out here, where the app defines its own numbers for the same data.
  const defs = Object.entries(m.metrics ?? {}).filter(([, d]) => !("ratio" in d) && d.resource === ir.scan);
  const own = raw.filter((x) => !defs.some(([, d]) => !("ratio" in d) && sameMeasure({ agg: d.agg, field: d.field, where: d.where }, x)));
  if (own.length && defs.length) {
    const names = Object.entries(m.metrics ?? {})
      .filter(([, d]) => ("ratio" in d ? (m.metrics?.[d.ratio[0]] as { resource?: string } | undefined)?.resource : d.resource) === ir.scan)
      .map(([, d]) => d.label);
    out.push(`Worked out here, not from the app's defined numbers (${names.join(", ")}).`);
  }
  return out.slice(0, 4);
}

const COMPUTE_WORDS = { ratio: "", share: "share of", running: "running total of", change: "change in", pctChange: "% change in" } as const;

const HIGHLIGHT_WORDS: Record<string, string> = { "<": "below", "<=": "at most", ">": "above", ">=": "at least", "=": "equal to", "!=": "other than" };

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const plural = (s: string) => (s.endsWith("s") ? s : s.endsWith("y") ? `${s.slice(0, -1)}ies` : `${s}s`);

/**
 * Diff lines for a refinement (Flow A step A5): "Measure: sales value (RON) →
 * pieces", "Filter: + Alder, Brightway". Computed from the two specs.
 */
export function diffDrafts(a: Draft, b: Draft, m: ContractManifest, opts: DescribeOptions = {}): string[] {
  const locale = opts.locale ?? m.defaultLocale;
  const ca: Ctx = { m, spec: a.body, opts, locale };
  const cb: Ctx = { m, spec: b.body, opts, locale };
  const out: string[] = [];
  if (a.body.component !== b.body.component) out.push(`Chart: ${a.body.component} → ${b.body.component}`);
  const ms = (c: Ctx) =>
    (c.spec.data.measures ?? []).map((raw) => {
      const x = measureOf(raw);
      return measurePhrase(c, x, true);
    });
  const [ma, mb] = [ms(ca), ms(cb)];
  if (ma.join("|") !== mb.join("|")) out.push(`Measure: ${ma.join(", ") || "none"} → ${mb.join(", ") || "none"}`);
  const fs = (c: Ctx) => (c.spec.data.where ?? []).map((w) => ({ key: JSON.stringify(w), text: filterPhrase(c, w, new Set()) }));
  const [fa, fb] = [fs(ca), fs(cb)];
  const fbKeys = new Set(fb.map((x) => x.key)),
    faKeys = new Set(fa.map((x) => x.key));
  for (const x of fb) if (!faKeys.has(x.key)) out.push(`Filter: + ${x.text.replace(/^(for|where|in) /, "")}`);
  for (const x of fa) if (!fbKeys.has(x.key)) out.push(`Filter: − ${x.text.replace(/^(for|where|in) /, "")}`);
  const ga = groupingPhrase(ca),
    gb = groupingPhrase(cb);
  if (ga !== gb && a.body.component === b.body.component) out.push(`Grouping: ${ga || "none"} → ${gb || "none"}`);
  const ta = localize(a.body.title, locale, m.defaultLocale),
    tb = localize(b.body.title, locale, m.defaultLocale);
  if (ta !== tb) out.push(`Title: ${ta} → ${tb}`);
  const ob = (s: Spec) =>
    s.component === "sankey" ? s.otherBucket?.maxTargets : s.component === "bar" ? s.otherBucket?.maxCategories : s.component === "pie" ? s.otherBucket?.maxSlices : undefined;
  if (ob(a.body) !== ob(b.body)) out.push(`Top: ${ob(a.body) ?? "all"} → ${ob(b.body) ?? "all"}`);
  if (a.body.data.limit !== b.body.data.limit) out.push(`Rows: at most ${a.body.data.limit} → ${b.body.data.limit}`);
  if (a.placement.slot !== b.placement.slot) out.push(`Placed: ${placedText(m, a, locale)} → ${placedText(m, b, locale)}`);
  const ia = invoked(a.body).intents.join(", "),
    ib = invoked(b.body).intents.join(", ");
  if (ia !== ib) out.push(`Changes: ${ia || "nothing"} → ${ib || "nothing"}`);
  return out;
}
