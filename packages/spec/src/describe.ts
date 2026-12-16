import type { ContractManifest } from "@bisquejs/contract";
import { fieldLabel, resourceLabel } from "@bisquejs/contract";
import { measureOf, type IR, type IRCond, type IRScalar } from "@bisquejs/ir";
import { describeExpr } from "./expr";
import { isBoard, isView, type BlockSpec, type BoardSpec, type Draft, type GapReason, type HighlightRule, type MetricsSpec, type SeriesSpec, type Spec } from "./schema";
import { invoked, invokedBody, viewsOf } from "./validate";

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
  /** Parts of the request a board does not include, in words the host chose (never the model's). */
  gaps: { what: string; why: string }[];
};

/** Why a part is missing, worded by the host. */
export const GAP_TEXT: Record<GapReason, string> = {
  not_in_app: "the app does not share this data with Bisque",
  not_allowed: "your role cannot see this data",
  needs_change: "it would change records, and this page only reads them",
  outside_data: "it needs data from outside the app",
  not_supported: "Bisque cannot build this kind of view yet",
};

/** How a highlight tone reads in the card text. */
const TONE_TEXT: Record<HighlightRule["tone"], string> = { bad: "as a problem", warn: "as a warning", good: "as good" };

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

/**
 * In a view that merges queries or computes columns, measures are referred
 * to by their names ("revenue", "expenses"): "amount − amount" says nothing.
 */
const named = (c: Ctx) => !!(c.spec.combine?.length || c.spec.derive?.length);
const humanize = (s: string) => s.replace(/_/g, " ");

function columnLabel(c: Ctx, col: string): string {
  for (const d of c.spec.derive ?? []) if (d.as === col) return d.label ? localize(d.label, c.locale, c.m.defaultLocale) : humanize(col);
  for (const q of [c.spec.data, ...(c.spec.combine ?? []).map((x) => x.data)]) {
    const qc: Ctx = q === c.spec.data ? c : { ...c, spec: { ...c.spec, data: q } as Spec };
    for (const raw of q.measures ?? []) {
      const { agg, field, as, where } = measureOf(raw);
      if (as !== col) continue;
      if (named(c) && as !== "value") return humanize(as);
      return `${measurePhrase(qc, agg, field, true)}${where ? ` ${where.map((w) => filterPhrase(qc, w, new Set())).join(" and ")}` : ""}`;
    }
  }
  const ir = c.spec.data;
  const [res, f] = col.includes(".") ? [col.slice(0, col.indexOf(".")), col.slice(col.indexOf(".") + 1)] : [ir.scan, col];
  const period = ir.bucket?.[col];
  return period ? `${period} of ${fieldLabel(c.m, res, f)}` : fieldLabel(c.m, res, f);
}

function fieldOf(c: Ctx, name: string): { res: string; f: string } {
  return name.includes(".") ? { res: name.slice(0, name.indexOf(".")), f: name.slice(name.indexOf(".") + 1) } : { res: c.spec.data.scan, f: name };
}

function measurePhrase(c: Ctx, agg: string, field: string, short = false): string {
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
      if (today && typeof today === "object" && "today" in today && today.today === 0) return `with ${label} today or later`;
      if (today && typeof today === "object" && "today" in today && today.today < 0) return `in the last ${-today.today} days`;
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
      return "";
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
  const measures = (ir.measures ?? []).map((raw) => {
    const { agg, field, as, where } = measureOf(raw);
    const phrase = `${measurePhrase(c, agg, field)}${where ? ` ${where.map((w) => filterPhrase(c, w, follows)).join(" and ")}` : ""}`;
    return named(c) && as !== "value" ? `${capitalize(humanize(as))} (${phrase.charAt(0).toLowerCase()}${phrase.slice(1)})` : phrase;
  });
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

function viewLines(c: Ctx, follows: Set<string>): { lines: string[]; click?: string } {
  const { spec, m, locale } = c;
  const lines = [headline(c, follows)];
  const ir = spec.data;
  for (const cb of spec.combine ?? []) {
    const cc: Ctx = { ...c, spec: { ...spec, data: cb.data } as Spec };
    const lead = (cb.data.measures ?? []).map((raw) => columnLabel(cc, measureOf(raw).as)).join(" and ");
    const filters = (cb.data.where ?? []).map((w) => filterPhrase(cc, w, follows)).filter(Boolean);
    lines.push(
      `Combined with ${lead || "rows"} from ${resourceLabel(m, cb.data.scan)}${filters.length ? ` ${filters.join(" ")}` : ""}, matched on ${cb.on.map((k) => columnLabel(c, k)).join(" and ")}.`,
    );
  }
  for (const d of spec.derive ?? [])
    lines.push(
      `Computed: ${columnLabel(c, d.as)} = ${describeExpr(
        d.value,
        (col) => columnLabel(c, col),
        (p) => paramLabel(c, p),
      )}.`,
    );
  if (spec.component === "sankey" && spec.encode.label === "share-of-source")
    lines.push(`Each flow is labelled with its share of the ${columnLabel(c, spec.encode.source)}'s total.`);
  if (spec.component === "sankey" && spec.otherBucket)
    lines.push(`${capitalize(plural(columnLabel(c, spec.encode.target)))} after the top ${spec.otherBucket.maxTargets} are grouped as Other.`);
  if (spec.component === "bar" && spec.otherBucket)
    lines.push(`${capitalize(plural(columnLabel(c, spec.encode.x)))} after the top ${spec.otherBucket.maxCategories} are grouped as Other.`);
  const order = ir.orderBy?.[0];
  if (order && ir.limit <= 50 && spec.component !== "sankey") lines.push(`Top ${ir.limit} by ${columnLabel(c, order[0])}${order[1] === "asc" ? ", lowest first" : ""}.`);
  for (const h of spec.highlight ?? []) {
    const what = spec.component === "kpi" ? "The number" : spec.component === "bar" ? "Bars" : "Rows";
    const v = scalarText(c, h.value);
    if (v.follows) follows.add(v.follows);
    lines.push(`${what} ${spec.component === "kpi" ? "is" : "are"} marked ${TONE_TEXT[h.tone]} when ${columnLabel(c, h.field)} ${comparison(h.op, v.text)}.`);
  }
  void locale;
  if (!spec.onClick) return { lines };
  const n = m.navigation[spec.onClick.navigate];
  return { lines, click: `Click an item to ${n?.describe ? n.describe.charAt(0).toLowerCase() + n.describe.slice(1) : `open ${spec.onClick.navigate}`}.` };
}

/** "is below 0", "is at most 7 days from today". */
function comparison(op: string, value: string): string {
  const words: Record<string, string> = { "=": "is", "!=": "is not", "<": "is below", "<=": "is at most", ">": "is above", ">=": "is at least" };
  const isDate = /today|\d{4}/.test(value) && !/^-?[\d,.]+$/.test(value);
  if (isDate && op === "<") return `is before ${value}`;
  if (isDate && op === ">") return `is after ${value}`;
  return `${words[op] ?? op} ${value}`;
}

/** Lower-cases a label's first letter for use mid-sentence, unless it starts an acronym ("RON"). */
const midSentence = (s: string) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);

function paramLabel(c: { spec: { params?: Spec["params"] }; locale: string; m: ContractManifest }, name: string): string {
  const p = c.spec.params?.[name];
  if (p && !("bind" in p)) return midSentence(localize(p.label, c.locale, c.m.defaultLocale));
  return humanize(name);
}

function calcLines(spec: MetricsSpec | SeriesSpec, board: BoardSpec, m: ContractManifest, locale: string, labels: Map<string, string>): string[] {
  const L = (t: Record<string, string>) => localize(t, locale, m.defaultLocale);
  const pc = { spec: { params: board.params }, locale, m };
  const text = (e: Parameters<typeof describeExpr>[0]) =>
    describeExpr(
      e,
      (col) => labels.get(col) ?? col.replace(/_/g, " "),
      (p) => paramLabel(pc, p),
    );
  if (spec.component === "metrics") {
    return spec.items.map((it) => {
      labels.set(it.id, midSentence(L(it.label)));
      const tone = (it.highlight ?? []).map((h) => ` Marked ${TONE_TEXT[h.tone]} when it ${comparison(h.op, h.value.toLocaleString("en"))}.`).join("");
      return `${L(it.label)} = ${text(it.value)}.${tone}`;
    });
  }
  labels.set("x", midSentence(L(spec.x.label)));
  const names = spec.lines.map((l) => midSentence(L(l.label))).join(" and ");
  const out = [`${capitalize(names)} for ${midSentence(L(spec.x.label))} from ${text(spec.x.from)} to ${text(spec.x.to)}.`];
  for (const l of spec.lines) {
    out.push(`${L(l.label)} = ${text(l.value)}.`);
    labels.set(l.id, midSentence(L(l.label)));
  }
  if (spec.mark) out.push(`Marks ${midSentence(L(spec.mark.label))} at ${text(spec.mark.at)}.`);
  return out;
}

function changesOf(views: Spec[], m: ContractManifest, locale: string, c: (s: Spec) => Ctx): string[] {
  const changes: string[] = [];
  for (const spec of views) {
    if (spec.component === "actionTable") {
      const i = m.intents[spec.encode.action.intent];
      changes.push(`${intentLabel(m, spec.encode.action.intent, locale)} for each selected row${i?.policy === "confirm" ? " (asks you first)" : ""}`);
    }
    if (spec.component === "grid")
      for (const col of spec.encode.columns)
        if (col.edit) {
          const i = m.intents[col.edit.intent];
          changes.push(`Editing ${columnLabel(c(spec), col.field)} calls ${intentLabel(m, col.edit.intent, locale)}${i?.policy === "confirm" ? " (asks you first)" : ""}`);
        }
  }
  return changes;
}

export function describeDraft(d: Draft, m: ContractManifest, opts: DescribeOptions = {}): Description {
  const locale = opts.locale ?? m.defaultLocale;
  const body = d.body;
  const follows = new Set<string>();
  const ctxOf = (spec: Spec): Ctx => ({ m, spec, opts, locale });
  const lines: string[] = [];
  let gaps: Description["gaps"] = [];
  if (isBoard(body)) {
    const labels = new Map<string, string>();
    lines.push(`A page of ${body.blocks.length} card${body.blocks.length === 1 ? "" : "s"}.`);
    body.blocks.forEach((b, i) => {
      const spec: BlockSpec = b.spec;
      const title = localize(spec.title, locale, m.defaultLocale);
      const head = `${i + 1}. ${title || "Figures"}`;
      if (isView(spec)) {
        const { lines: vl, click: ck } = viewLines(ctxOf({ ...spec, params: body.params } as Spec), follows);
        lines.push(`${head} (${COMPONENT_WORD[spec.component]}): ${vl[0]}`, ...vl.slice(1), ...(ck ? [ck] : []));
      } else lines.push(`${head}:`, ...calcLines(spec, body, m, locale, labels));
    });
    gaps = (body.gaps ?? []).map((g) => ({ what: localize(g.what, locale, m.defaultLocale), why: GAP_TEXT[g.reason] }));
  }
  const single = isBoard(body) ? undefined : viewLines(ctxOf(body), follows);
  if (single) lines.push(...single.lines);
  for (const [, p] of Object.entries(body.params ?? {})) if (!("bind" in p)) lines.push(`Adjustable: ${localize(p.label, locale, m.defaultLocale)}.`);
  for (const f of follows) lines.push(`Follows ${f}.`);
  if (single?.click) lines.push(single.click);
  for (const g of gaps) lines.push(`Not included: ${g.what}, because ${g.why}.`);
  const views = viewsOf(body).map((v) => v.spec);
  const changes = changesOf(views, m, locale, ctxOf);
  const invokedIntents = invokedBody(body).intents;
  return {
    title: localize(body.title, locale, m.defaultLocale),
    lines,
    reads: d.manifest.reads.map((r) => resourceLabel(m, r)),
    changes: changes.length ? changes : invokedIntents.length ? invokedIntents.map((i) => intentLabel(m, i, locale)) : [],
    placed: placedText(m, d, locale),
    gaps,
  };
}

const COMPONENT_WORD: Record<Spec["component"], string> = {
  sankey: "flow",
  bar: "bar chart",
  line: "line chart",
  area: "area chart",
  table: "table",
  kpi: "number",
  grid: "editable table",
  actionTable: "action table",
};

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const plural = (s: string) => (s.endsWith("s") ? s : s.endsWith("y") ? `${s.slice(0, -1)}ies` : `${s}s`);

/**
 * Diff lines for a refinement (Flow A step A5): "Measure: sales value (RON) →
 * pieces", "Filter: + Metro, TABAC". Computed from the two specs.
 */
export function diffDrafts(a: Draft, b: Draft, m: ContractManifest, opts: DescribeOptions = {}): string[] {
  const locale = opts.locale ?? m.defaultLocale;
  if (isBoard(a.body) || isBoard(b.body)) return diffBoards(a, b, m, opts);
  return diffViews(a as Draft & { body: Spec }, b as Draft & { body: Spec }, m, opts, locale);
}

function blocksOf(body: Draft["body"]): BlockSpec[] {
  return isBoard(body) ? body.blocks.map((x) => ({ ...x.spec, ...(isView(x.spec) ? { params: body.params } : {}) }) as BlockSpec) : [body];
}

/** Board refinements, card by card: views diff as views do, other cards by title. */
function diffBoards(a: Draft, b: Draft, m: ContractManifest, opts: DescribeOptions): string[] {
  const locale = opts.locale ?? m.defaultLocale;
  const out: string[] = [];
  const L = (t: Record<string, string> | undefined) => localize(t, locale, m.defaultLocale);
  if (L(a.body.title) !== L(b.body.title)) out.push(`Title: ${L(a.body.title)} → ${L(b.body.title)}`);
  const [ba, bb] = [blocksOf(a.body), blocksOf(b.body)];
  if (ba.length !== bb.length) out.push(`Cards: ${ba.length} → ${bb.length}`);
  for (let i = 0; i < Math.max(ba.length, bb.length); i++) {
    const [x, y] = [ba[i], bb[i]];
    if (!x) out.push(`Card ${i + 1}: + ${L(y.title) || y.component}`);
    else if (!y) out.push(`Card ${i + 1}: − ${L(x.title) || x.component}`);
    else if (isView(x) && isView(y)) {
      const shell = (d: Draft, spec: Spec) => ({ ...d, body: spec, manifest: { reads: [], acts: [] } });
      for (const l of diffViews(shell(a, x), shell(b, y), m, opts, locale).filter((l) => !l.startsWith("Placed:"))) out.push(`Card ${i + 1}: ${l}`);
    } else if (JSON.stringify(x) !== JSON.stringify(y)) out.push(`Card ${i + 1}: ${L(x.title) || x.component} changed`);
  }
  const gaps = (d: Draft) => (isBoard(d.body) ? (d.body.gaps ?? []).map((g) => L(g.what)) : []);
  const [ga, gb] = [gaps(a), gaps(b)];
  for (const g of gb) if (!ga.includes(g)) out.push(`Not included: + ${g}`);
  for (const g of ga) if (!gb.includes(g)) out.push(`Not included: − ${g}`);
  if (a.placement.slot !== b.placement.slot) out.push(`Placed: ${placedText(m, a, locale)} → ${placedText(m, b, locale)}`);
  const [ia, ib] = [invokedBody(a.body).intents.join(", "), invokedBody(b.body).intents.join(", ")];
  if (ia !== ib) out.push(`Changes: ${ia || "nothing"} → ${ib || "nothing"}`);
  return out;
}

function diffViews(a: Draft & { body: Spec }, b: Draft & { body: Spec }, m: ContractManifest, opts: DescribeOptions, locale: string): string[] {
  const ca: Ctx = { m, spec: a.body, opts, locale };
  const cb: Ctx = { m, spec: b.body, opts, locale };
  const out: string[] = [];
  if (a.body.component !== b.body.component) out.push(`Chart: ${a.body.component} → ${b.body.component}`);
  const ms = (c: Ctx) =>
    (c.spec.data.measures ?? []).map((raw) => {
      const x = measureOf(raw);
      return measurePhrase(c, x.agg, x.field, true);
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
  const dv = (s: Spec) => (s.derive ?? []).map((d) => d.as).join(", ");
  if (dv(a.body) !== dv(b.body)) out.push(`Computed: ${dv(a.body) || "none"} → ${dv(b.body) || "none"}`);
  const cbn = (s: Spec) => (s.combine ?? []).length;
  if (cbn(a.body) !== cbn(b.body)) out.push(`Combined queries: ${cbn(a.body)} → ${cbn(b.body)}`);
  const ob = (s: Spec) => (s.component === "sankey" ? s.otherBucket?.maxTargets : s.component === "bar" ? s.otherBucket?.maxCategories : undefined);
  if (ob(a.body) !== ob(b.body)) out.push(`Top: ${ob(a.body) ?? "all"} → ${ob(b.body) ?? "all"}`);
  if (a.body.data.limit !== b.body.data.limit) out.push(`Rows: at most ${a.body.data.limit} → ${b.body.data.limit}`);
  if (a.placement.slot !== b.placement.slot) out.push(`Placed: ${placedText(m, a, locale)} → ${placedText(m, b, locale)}`);
  const ia = invoked(a.body).intents.join(", "),
    ib = invoked(b.body).intents.join(", ");
  if (ia !== ib) out.push(`Changes: ${ia || "nothing"} → ${ib || "nothing"}`);
  return out;
}
