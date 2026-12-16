import { nest, problem, type Problem, type Role } from "@bisquejs/core";
import { canAct, type ContractManifest, type FieldType } from "@bisquejs/contract";
import { validateIR, zodProblems, type Column } from "@bisquejs/ir";
import { checkExpr } from "./expr";
import { checkPipeline, checkRowConds, type Derive, type Step } from "./pipeline";
import { localize } from "./describe";
import {
  BOARD_MAX_BLOCKS,
  BOARD_MAX_QUERIES,
  DraftSchema,
  isBoard,
  isView,
  type ArgExpr,
  type Body,
  type Draft,
  type MetricsSpec,
  type Param,
  type SeriesSpec,
  type Spec,
} from "./schema";

export type DraftValidation = {
  ok: boolean;
  problems: Problem[];
  /** Non-blocking: shown in the card, not sent for repair. */
  warnings: Problem[];
  draft?: Draft;
  /** Output columns of a single view (query, merged and computed columns). Empty for a board. */
  columns: Record<string, Column>;
  touched: string[];
  /** For a board: each block's columns, by block index (metric ids for metrics, x and lines for a series). */
  blocks?: { columns: Record<string, Column> }[];
};

export type DraftValidateOptions = {
  /** The acting user's role. Reads and acts are checked against it (P2, P3). */
  role: Role;
};

/** Keys that belong to automations, not views: a view runs only while it is open. */
const DEFERRED_KEYS = ["schedule", "channel", "cron", "notify"];

/**
 * Invariant 7: specs never carry CSS, URLs or HTML. Field names and labels
 * cannot legitimately contain any of these, so the check is a blunt scan of
 * every string in the body.
 */
const UNSAFE = [/<\s*\/?\s*[a-z!]/i, /[a-z][a-z0-9+.-]*:\/\//i, /javascript:/i, /data:[a-z]+\//i, /url\s*\(/i, /expression\s*\(/i, /@import/i, /\bstyle\s*=/i, /\bon[a-z]+\s*=/i];

const at = (path: string, k: string | number) => (path ? `${path}.${k}` : String(k));

function scanStrings(v: unknown, path: string, out: Problem[], deferred = true) {
  if (typeof v === "string") {
    if (UNSAFE.some((re) => re.test(v))) out.push(problem(path, "unsafe_text", "text may not contain HTML, CSS or URLs"));
    return;
  }
  if (Array.isArray(v)) return v.forEach((x, i) => scanStrings(x, at(path, i), out, deferred));
  if (v && typeof v === "object")
    for (const [k, x] of Object.entries(v)) {
      if (deferred && DEFERRED_KEYS.includes(k))
        out.push(problem(at(path, k), "deferred", "a view runs only while it is open; schedules and delivery are automations (propose_automation), not part of a view"));
      scanStrings(x, at(path, k), out, deferred);
    }
}

/** Invariant 7 for any proposal: no HTML, CSS or URLs in any string. */
export function unsafeTextProblems(input: unknown): Problem[] {
  const out: Problem[] = [];
  scanStrings(input, "", out, false);
  return out;
}

export function paramTypes(params: Record<string, Param> | undefined, m: ContractManifest): Record<string, FieldType | "any" | "range"> {
  const out: Record<string, FieldType | "any" | "range"> = {};
  const types: Record<string, FieldType | "any" | "range"> = { slider: "number", number: "number", toggle: "boolean", date: "date", dateRange: "range", text: "string" };
  for (const [name, p] of Object.entries(params ?? {})) {
    if ("bind" in p) out[name] = m.context[p.bind.slice("host.context.".length)]?.type.type ?? "any";
    else out[name] = types[p.control] ?? "any";
  }
  return out;
}

/** Every column the encode block refers to. */
export function encodeColumns(spec: Spec): { path: string; col: string; numeric?: boolean }[] {
  const e = spec.encode as Record<string, unknown>;
  switch (spec.component) {
    case "sankey":
      return [
        { path: "encode.source", col: spec.encode.source },
        { path: "encode.target", col: spec.encode.target },
        { path: "encode.value", col: spec.encode.value, numeric: true },
      ];
    case "bar":
    case "line":
    case "area": {
      const ys = Array.isArray(spec.encode.y) ? spec.encode.y : [spec.encode.y];
      return [
        { path: "encode.x", col: spec.encode.x },
        ...ys.map((y, i) => ({ path: Array.isArray(spec.encode.y) ? `encode.y.${i}` : "encode.y", col: y, numeric: true })),
        ...(spec.encode.series ? [{ path: "encode.series", col: spec.encode.series }] : []),
      ];
    }
    case "kpi":
      return [{ path: "encode.value", col: spec.encode.value, numeric: true }];
    case "table":
      return spec.encode.columns.map((c, i) => ({ path: `encode.columns.${i}.field`, col: c.field }));
    case "grid":
    case "actionTable":
      return [{ path: "encode.rowKey", col: e.rowKey as string }, ...(e.columns as { field: string }[]).map((c, i) => ({ path: `encode.columns.${i}.field`, col: c.field }))];
    case "pie":
      return [
        { path: "encode.label", col: spec.encode.label },
        { path: "encode.value", col: spec.encode.value, numeric: true },
      ];
    case "scatter":
      return [
        { path: "encode.x", col: spec.encode.x, numeric: true },
        { path: "encode.y", col: spec.encode.y, numeric: true },
        ...(spec.encode.size ? [{ path: "encode.size", col: spec.encode.size, numeric: true }] : []),
        ...(spec.encode.label ? [{ path: "encode.label", col: spec.encode.label }] : []),
        ...(spec.encode.series ? [{ path: "encode.series", col: spec.encode.series }] : []),
      ];
    case "heatmap":
      return [
        { path: "encode.x", col: spec.encode.x },
        { path: "encode.y", col: spec.encode.y },
        { path: "encode.value", col: spec.encode.value, numeric: true },
      ];
    case "funnel":
      return [
        { path: "encode.stage", col: spec.encode.stage },
        { path: "encode.value", col: spec.encode.value, numeric: true },
      ];
    case "waterfall":
      return [
        { path: "encode.x", col: spec.encode.x },
        { path: "encode.value", col: spec.encode.value, numeric: true },
      ];
    case "gauge":
      return [{ path: "encode.value", col: spec.encode.value, numeric: true }];
  }
}

function argRefs(expr: ArgExpr, path: string, out: { path: string; kind: "field" | "input" | "param"; name: string }[]) {
  if ("field" in expr) out.push({ path, kind: "field", name: expr.field });
  else if ("input" in expr) out.push({ path, kind: "input", name: expr.input });
  else if ("param" in expr) out.push({ path, kind: "param", name: expr.param });
  else if ("template" in expr) for (const m of expr.template.matchAll(/\{([^}]+)\}/g)) out.push({ path, kind: "field", name: m[1] });
  else if ("list" in expr) expr.list.forEach((x, i) => argRefs(x, `${path}.list.${i}`, out));
}

/** Intents and navigations a spec invokes. */
export function invoked(spec: Spec): { intents: string[]; navigations: string[] } {
  const intents = new Set<string>();
  if (spec.component === "actionTable") intents.add(spec.encode.action.intent);
  if (spec.component === "grid") for (const c of spec.encode.columns) if (c.edit) intents.add(c.edit.intent);
  return { intents: [...intents], navigations: spec.onClick && "navigate" in spec.onClick ? [spec.onClick.navigate] : [] };
}

/**
 * The views a body holds, each with the params it runs with: a single spec
 * is its own view; a board's views share the board's params. `path` is where
 * the view sits in the draft, for problems and diagnostics.
 */
export function viewsOf(body: Body): { spec: Spec; path: string; index: number }[] {
  if (!isBoard(body)) return [{ spec: body, path: "body", index: 0 }];
  const out: { spec: Spec; path: string; index: number }[] = [];
  body.blocks.forEach((b, i) => {
    if (isView(b.spec)) out.push({ spec: { ...b.spec, params: body.params } as Spec, path: `body.blocks.${i}.spec`, index: i });
  });
  return out;
}

/** Intents and navigations a whole body invokes, over every view of a board. */
export function invokedBody(body: Body): { intents: string[]; navigations: string[] } {
  const intents = new Set<string>();
  const navigations = new Set<string>();
  for (const { spec } of viewsOf(body)) {
    const x = invoked(spec);
    for (const i of x.intents) intents.add(i);
    for (const n of x.navigations) navigations.add(n);
  }
  return { intents: [...intents], navigations: [...navigations] };
}

/** Components highlight rules apply to: rows of tables, a single number, bars, slices, points and stages. */
const HIGHLIGHTABLE = ["table", "grid", "actionTable", "kpi", "bar", "pie", "scatter", "funnel", "waterfall", "gauge"];
const SINGLE = ["kpi", "gauge"];
const ORDERED = ["number", "date", "datetime", "string", "enum"];

type ViewCtx = {
  m: ContractManifest;
  opts: DraftValidateOptions;
  P: Problem[];
  reads: string[];
  locale: string;
  inputs?: Set<string>;
};

/**
 * One view's checks: its query and merges (Q, P2), computed columns, encode,
 * highlight rules, invoked intents and their arguments. Returns what the
 * view reads and invokes so the caller can check the manifest once.
 */
function checkView(spec: Spec, path: string, c: ViewCtx): { columns: Record<string, Column>; touched: string[]; intents: string[]; queries: number } {
  const { m, opts, P } = c;
  const params = paramTypes(spec.params, m);
  const v = validateIR(spec.data, m, { reads: c.reads, role: opts.role, params });
  P.push(...nest(`${path}.data`, v.problems));
  const columns: Record<string, Column> = { ...v.columns };
  const touched = new Set(v.touched);
  let queries = 1;

  // Merged queries: each one is checked like the main query, and joined on columns both produce.
  (spec.combine ?? []).forEach((cb, i) => {
    const at = `${path}.combine.${i}`;
    queries++;
    const w = validateIR(cb.data, m, { reads: c.reads, role: opts.role, params });
    P.push(...nest(`${at}.data`, w.problems));
    for (const t of w.touched) touched.add(t);
    if (!v.ir || !w.ir) return;
    cb.on.forEach((k, j) => {
      if (!v.columns[k]) P.push(problem(`${at}.on.${j}`, "encode", `"${k}" is not a column of the main query (columns: ${Object.keys(v.columns).join(", ")})`));
      if (!w.columns[k]) P.push(problem(`${at}.on.${j}`, "encode", `"${k}" is not a column of this query (columns: ${Object.keys(w.columns).join(", ")})`));
    });
    for (const [name, col] of Object.entries(w.columns)) {
      if (cb.on.includes(name)) continue;
      if (columns[name]) P.push(problem(`${at}.data`, "encode", `"${name}" is already a column; give this query's measure another name with "as"`));
      else columns[name] = { ...col, nullable: true };
    }
  });

  // Computed columns and row steps, in the browser, over the columns before them.
  const piped = checkPipeline(spec, columns, params, path, c.locale);
  P.push(...piped.problems);
  for (const k of Object.keys(columns)) delete columns[k];
  Object.assign(columns, piped.columns);

  if (v.ir) {
    for (const { path: p, col, numeric } of encodeColumns(spec)) {
      const x = columns[col];
      if (!x) P.push(problem(`${path}.${p}`, "encode", `"${col}" is not a column of the query (columns: ${Object.keys(columns).join(", ")})`));
      else if (numeric && x.type !== "number") P.push(problem(`${path}.${p}`, "encode", `"${col}" must be a number column`));
    }
    if (SINGLE.includes(spec.component) && v.ir.groupBy?.length && !spec.steps?.length)
      P.push(problem(`${path}.data.groupBy`, "encode", `a ${spec.component === "kpi" ? "KPI" : "gauge"} shows one number; remove groupBy (or reduce the rows with a group step)`));
    if (SINGLE.includes(spec.component) && spec.combine?.length)
      P.push(problem(`${path}.combine`, "encode", "a KPI shows one number; combine queries in a table or chart, or compute the number with derive"));
    if (spec.component === "gauge")
      for (const k of ["min", "max", "target"] as const) {
        const e = spec.encode[k];
        if (e !== undefined) P.push(...checkExpr(e, { columns, params }, `${path}.encode.${k}`));
      }
    if (spec.component === "sankey" && spec.encode.source === spec.encode.target) P.push(problem(`${path}.encode.target`, "encode", "source and target must differ"));
  }

  // Highlight rules: a fixed tone on rows, a KPI's value or bars that match.
  if (spec.highlight?.length && !HIGHLIGHTABLE.includes(spec.component))
    P.push(problem(`${path}.highlight`, "encode", `highlight works on ${HIGHLIGHTABLE.join(", ")}, not ${spec.component}`));
  (spec.highlight ?? []).forEach((h, i) => {
    const at = `${path}.highlight.${i}`;
    if ("when" in h) return void P.push(...checkRowConds(h.when, columns, params, `${at}.when`));
    const col = columns[h.field];
    if (!col) return void P.push(problem(`${at}.field`, "encode", `"${h.field}" is not a column (columns: ${Object.keys(columns).join(", ")})`));
    if ((spec.component === "kpi" || spec.component === "gauge") && h.field !== spec.encode.value)
      P.push(problem(`${at}.field`, "encode", `a ${spec.component === "kpi" ? "KPI" : "gauge"} highlights its own value, "${spec.encode.value}"`));
    if (!["=", "!="].includes(h.op) && !ORDERED.includes(col.type)) P.push(problem(`${at}.op`, "type", `${h.field} is ${col.type} and cannot be compared with ${h.op}`));
    const val = h.value;
    if (val && typeof val === "object" && "param" in val) {
      if (!params[val.param]) P.push(problem(`${at}.value`, "unknown_param", `param "${val.param}" is not declared`));
    } else if (val && typeof val === "object" && "today" in val) {
      if (col.type !== "date" && col.type !== "datetime") P.push(problem(`${at}.value`, "type", "{today: n} compares only with date columns"));
    } else if (val !== null && col.type === "number" && typeof val !== "number") P.push(problem(`${at}.value`, "type", `${h.field} is a number`));
  });

  // Acts (I): every invoked intent must exist and be allowed (P3); the manifest is checked by the caller.
  const { intents, navigations } = invoked(spec);
  for (const i of intents) {
    if (!m.intents[i]) P.push(problem(path, "unknown_intent", `unknown intent "${i}" (intents: ${Object.keys(m.intents).join(", ") || "none"})`));
    else if (!canAct(m, opts.role, i)) P.push(problem("manifest.acts", "role_denied", `role ${opts.role} cannot use ${i}`));
  }
  for (const n of navigations)
    if (!m.navigation[n])
      P.push(problem(`${path}.onClick.navigate`, "unknown_intent", `unknown navigation "${n}" (navigations: ${Object.keys(m.navigation).join(", ") || "none"})`));

  // Arguments: names must exist in the intent's schema; references must resolve.
  const inputs = new Set(spec.component === "actionTable" ? (spec.encode.inputs ?? []).map((x) => x.name) : []);
  const checkArgs = (args: Record<string, ArgExpr>, schema: Record<string, unknown> | undefined, at: string, extra: string[] = []) => {
    const props = Object.keys((schema?.properties ?? {}) as Record<string, unknown>);
    const required = ((schema?.required ?? []) as string[]).filter((r) => !extra.includes(r));
    for (const k of Object.keys(args)) if (!props.includes(k)) P.push(problem(`${at}.${k}`, "schema", `unknown argument "${k}" (arguments: ${props.join(", ")})`));
    for (const r of required) if (!(r in args)) P.push(problem(at, "schema", `missing argument "${r}"`));
    const refs: Parameters<typeof argRefs>[2] = [];
    for (const [k, e] of Object.entries(args)) argRefs(e, `${at}.${k}`, refs);
    for (const r of refs) {
      if (r.kind === "field" && !columns[r.name]) P.push(problem(r.path, "encode", `"${r.name}" is not a column of the query`));
      if (r.kind === "input" && !inputs.has(r.name)) P.push(problem(r.path, "encode", `"${r.name}" is not a declared row input`));
      if (r.kind === "param" && !spec.params?.[r.name]) P.push(problem(r.path, "unknown_param", `param "${r.name}" is not declared`));
    }
  };
  if (spec.component === "actionTable") checkArgs(spec.encode.action.args, m.intents[spec.encode.action.intent]?.args, `${path}.encode.action.args`);
  if (spec.component === "grid")
    spec.encode.columns.forEach((col, i) => col.edit && checkArgs(col.edit.args, m.intents[col.edit.intent]?.args, `${path}.encode.columns.${i}.edit.args`, [col.edit.value]));
  if (spec.onClick && "navigate" in spec.onClick) checkArgs(spec.onClick.args, m.navigation[spec.onClick.navigate]?.args, `${path}.onClick.args`);
  if (spec.onClick && "set" in spec.onClick) {
    // A click sets a param the user can also see and clear: a select, a pick chip, a text or a date input.
    const target = spec.params?.[spec.onClick.set];
    if (!target) P.push(problem(`${path}.onClick.set`, "unknown_param", `param "${spec.onClick.set}" is not declared`));
    else if ("bind" in target || !["select", "pick", "text", "date"].includes(target.control))
      P.push(problem(`${path}.onClick.set`, "schema", "a click can set a select, pick, text or date param"));
    const refs: Parameters<typeof argRefs>[2] = [];
    argRefs(spec.onClick.value, `${path}.onClick.value`, refs);
    for (const r of refs) {
      if (r.kind === "field" && !columns[r.name]) P.push(problem(r.path, "encode", `"${r.name}" is not a column of the query`));
      if (r.kind !== "field") P.push(problem(r.path, "schema", "a click sets a param from the clicked row's columns"));
    }
  }

  return { columns, touched: [...touched], intents, queries };
}

/** Param declarations: binds name context the slot provides (I5); controls have sane bounds. */
function checkParams(
  params: Record<string, Param> | undefined,
  path: string,
  m: ContractManifest,
  slotName: string,
  slot: ContractManifest["slots"][string] | undefined,
  P: Problem[],
) {
  for (const [name, p] of Object.entries(params ?? {})) {
    if ("bind" in p) {
      const key = p.bind.slice("host.context.".length);
      if (!m.context[key]) P.push(problem(`${path}.${name}.bind`, "context", `the host declares no context "${key}"`));
      else if (slot && !slot.context.includes(key))
        P.push(problem(`${path}.${name}.bind`, "context", `slot ${slotName} does not provide context "${key}" (it provides: ${slot.context.join(", ") || "nothing"})`));
    } else if (p.control === "slider" && (p.min >= p.max || p.default < p.min || p.default > p.max)) {
      P.push(problem(`${path}.${name}`, "schema", "slider needs min < max and a default between them"));
    } else if (p.control === "select") {
      if (!!p.options === !!p.from) P.push(problem(`${path}.${name}`, "schema", 'a select takes either "options" or "from", not both'));
      if (p.options && !p.options.some((o) => o.value === p.default) && !(p.optional && p.default === null))
        P.push(problem(`${path}.${name}.default`, "schema", "the default must be one of the options (or null with optional)"));
    } else if (p.control === "date" && p.min && p.max && typeof p.min === "string" && typeof p.max === "string" && p.min > p.max) {
      P.push(problem(`${path}.${name}`, "schema", "a date input needs min before max"));
    } else if (
      p.control === "number" &&
      ((p.min !== undefined && p.max !== undefined && p.min >= p.max) || (p.min !== undefined && p.default < p.min) || (p.max !== undefined && p.default > p.max))
    ) {
      P.push(problem(`${path}.${name}`, "schema", "a number input needs min < max and a default between them"));
    }
  }
}

/** Selects whose options come from a query: each query is checked like a view's (reads, role, columns). */
function checkParamQueries(params: Record<string, Param> | undefined, path: string, c: ViewCtx): { touched: string[]; queries: number } {
  const touched = new Set<string>();
  let queries = 0;
  for (const [name, p] of Object.entries(params ?? {})) {
    if ("bind" in p || p.control !== "select" || !p.from) continue;
    queries++;
    const at = `${path}.${name}.from`;
    const v = validateIR(p.from.data, c.m, { reads: c.reads, role: c.opts.role });
    c.P.push(...nest(`${at}.data`, v.problems));
    for (const t of v.touched) touched.add(t);
    if (!v.ir) continue;
    for (const k of ["value", "label"] as const) {
      const col = p.from[k];
      if (col !== undefined && !v.columns[col]) c.P.push(problem(`${at}.${k}`, "encode", `"${col}" is not a column of this query (columns: ${Object.keys(v.columns).join(", ")})`));
    }
  }
  return { touched: [...touched], queries };
}

/** Metric cards and what-if series: formulas over the board's inputs and the metrics before them; metrics may read the data. */
export type QueryPipeline = { data: unknown; combine?: { data: unknown; on: string[] }[]; derive?: Derive[]; steps?: Step[] };

/**
 * A query with its merges, computed columns and steps, outside a view (a
 * metric's `from`, an automation's report section): every query checked
 * with the role and the declared reads, then the pipeline over the columns.
 */
export function checkQuery(
  f: QueryPipeline,
  path: string,
  m: ContractManifest,
  opts: { reads: string[]; role: Role; params?: Record<string, FieldType | "any" | "range">; locale: string },
): { ok: boolean; columns: Record<string, Column>; touched: string[]; queries: number; params: string[]; problems: Problem[] } {
  const P: Problem[] = [];
  const touched = new Set<string>();
  const used = new Set<string>();
  const v = validateIR(f.data, m, { reads: opts.reads, role: opts.role, params: opts.params });
  P.push(...nest(`${path}.data`, v.problems));
  for (const t of v.touched) touched.add(t);
  for (const p of v.params) used.add(p);
  const cols: Record<string, Column> = { ...v.columns };
  (f.combine ?? []).forEach((cb, j) => {
    const w = validateIR(cb.data, m, { reads: opts.reads, role: opts.role, params: opts.params });
    P.push(...nest(`${path}.combine.${j}.data`, w.problems));
    for (const t of w.touched) touched.add(t);
    for (const p of w.params) used.add(p);
    for (const [name, col] of Object.entries(w.columns)) if (!cb.on.includes(name)) cols[name] ??= { ...col, nullable: true };
  });
  let columns = cols;
  if (v.ir) {
    const piped = checkPipeline(f, cols, opts.params ?? {}, path, opts.locale);
    P.push(...piped.problems);
    columns = piped.columns;
  }
  return { ok: !!v.ir && !P.length, columns, touched: [...touched], queries: 1 + (f.combine?.length ?? 0), params: [...used], problems: P };
}

function checkCalc(
  spec: MetricsSpec | SeriesSpec,
  path: string,
  metrics: Record<string, Column>,
  params: Record<string, FieldType | "any" | "range">,
  c: ViewCtx,
): { columns: Record<string, Column>; touched: string[]; queries: number } {
  const P = c.P;
  const num = (label?: string): Column => ({ type: "number", nullable: true, derived: true, ...(label ? { label } : {}) });
  const touched = new Set<string>();
  let queries = 0;
  if (spec.component === "metrics") {
    const own: Record<string, Column> = {};
    spec.items.forEach((it, i) => {
      const at = `${path}.items.${i}`;
      if (metrics[it.id] || own[it.id]) return void P.push(problem(`${at}.id`, "schema", `"${it.id}" is already a metric`));
      if (!it.value === !it.from) P.push(problem(at, "schema", 'a metric takes either "value" (a formula) or "from" (a number from the data)'));
      if (it.value) P.push(...checkExpr(it.value, { columns: { ...metrics, ...own }, params }, `${at}.value`));
      if (it.from) {
        const f = it.from;
        const q = checkQuery(f, `${at}.from`, c.m, { reads: c.reads, role: c.opts.role, params, locale: c.locale });
        P.push(...q.problems);
        for (const t of q.touched) touched.add(t);
        queries += q.queries;
        if (q.ok) {
          const col = q.columns[f.col];
          if (!col) P.push(problem(`${at}.from.col`, "encode", `"${f.col}" is not a column here (columns: ${Object.keys(q.columns).join(", ")})`));
          else if (col.type !== "number" && f.reduce !== "count") P.push(problem(`${at}.from.col`, "type", `"${f.col}" must be a number (or reduce it with count)`));
        }
      }
      own[it.id] = { ...num(Object.values(it.label)[0]), ...(it.format ? { format: it.format } : {}) };
    });
    return { columns: own, touched: [...touched], queries };
  }
  P.push(...checkExpr(spec.x.from, { columns: metrics, params }, `${path}.x.from`));
  P.push(...checkExpr(spec.x.to, { columns: metrics, params }, `${path}.x.to`));
  if (spec.mark) P.push(...checkExpr(spec.mark.at, { columns: metrics, params }, `${path}.mark.at`));
  const cols: Record<string, Column> = { x: num(Object.values(spec.x.label)[0]) };
  spec.lines.forEach((l, i) => {
    const at = `${path}.lines.${i}`;
    if (cols[l.id] || metrics[l.id]) return void P.push(problem(`${at}.id`, "schema", `"${l.id}" is already a name here; lines need their own ids (not x)`));
    P.push(...checkExpr(l.value, { columns: { ...metrics, ...cols }, params }, `${at}.value`));
    cols[l.id] = num(Object.values(l.label)[0]);
  });
  return { columns: cols, touched: [], queries: 0 };
}

/**
 * The host-side validator: the authority on whether a proposal is
 * acceptable (Invariant 3). The conductor runs the same function for a fast
 * repair loop, but only this run, in the host, decides what renders.
 */
export function validateDraft(input: unknown, m: ContractManifest, opts: DraftValidateOptions): DraftValidation {
  const out: DraftValidation = { ok: false, problems: [], warnings: [], columns: {}, touched: [] };
  const P = out.problems;
  scanStrings(input, "", P);
  const parsed = DraftSchema.safeParse(input);
  if (!parsed.success) {
    P.push(...zodProblems(parsed.error));
    return dedupe(out);
  }
  const draft = parsed.data;
  out.draft = draft;
  const body = draft.body;

  // Placement (S): the slot must exist and accept this kind.
  const slot = m.slots[draft.placement.slot];
  if (!slot) P.push(problem("placement.slot", "unknown_slot", `unknown slot "${draft.placement.slot}" (slots: ${Object.keys(m.slots).join(", ")})`));
  else {
    const asPage = slot.accepts.includes("page") && !slot.accepts.includes("spec");
    if (!asPage && !slot.accepts.includes("spec")) P.push(problem("placement.slot", "slot_kind", `slot ${draft.placement.slot} does not accept specs`));
    if (asPage && !draft.placement.label?.[m.defaultLocale]) P.push(problem("placement.label", "schema", `a page in ${draft.placement.slot} needs a label in ${m.defaultLocale}`));
  }

  checkParams(body.params, "body.params", m, draft.placement.slot, slot, P);
  const ctx: ViewCtx = { m, opts, P, reads: draft.manifest.reads, locale: m.defaultLocale };
  const touched = new Set<string>();
  const intents = new Set<string>();
  const pq = checkParamQueries(body.params, "body.params", ctx);
  for (const t of pq.touched) touched.add(t);

  if (isBoard(body)) {
    out.blocks = [];
    const metrics: Record<string, Column> = {};
    const params = paramTypes(body.params, m);
    const tabs = body.tabs?.length ?? 1;
    // Queries per tab: the tab's own views, plus what every tab runs (metrics read from data, select options).
    const perTab = new Array(tabs).fill(0);
    let shared = pq.queries;
    const cards = new Array(tabs).fill(0);
    body.blocks.forEach((b, i) => {
      const path = `body.blocks.${i}.spec`;
      const tab = b.tab ?? 0;
      if (tab >= tabs) P.push(problem(`body.blocks.${i}.tab`, "schema", body.tabs ? `there are ${tabs} tabs (0–${tabs - 1})` : "this board has no tabs; leave tab out"));
      else cards[tab]++;
      if (!localize(b.spec.title, m.defaultLocale, "") && b.spec.component !== "metrics") P.push(problem(`${path}.title`, "locale", `title needs a ${m.defaultLocale} entry`));
      if (isView(b.spec)) {
        if (b.spec.params) P.push(problem(`${path}.params`, "schema", "in a board, declare params once on the board (body.params); every card can use them"));
        const r = checkView({ ...b.spec, params: body.params } as Spec, path, ctx);
        for (const t of r.touched) touched.add(t);
        for (const x of r.intents) intents.add(x);
        if (tab < tabs) perTab[tab] += r.queries;
        out.blocks!.push({ columns: r.columns });
      } else {
        const r = checkCalc(b.spec, path, metrics, params, ctx);
        for (const t of r.touched) touched.add(t);
        shared += r.queries;
        if (b.spec.component === "metrics") Object.assign(metrics, r.columns);
        out.blocks!.push({ columns: r.columns });
      }
    });
    cards.forEach((n, t) => {
      if (n > BOARD_MAX_BLOCKS)
        P.push(
          problem(
            "body.blocks",
            "limit",
            `${body.tabs ? `tab ${t + 1} has` : "a board may have"} at most ${BOARD_MAX_BLOCKS} cards${body.tabs ? `; it has ${n}` : `; it has ${n} (add tabs for more)`}`,
          ),
        );
      if (!n && body.tabs) P.push(problem("body.tabs", "schema", `tab ${t + 1} has no cards`));
    });
    perTab.forEach((n, t) => {
      if (n + shared > BOARD_MAX_QUERIES)
        P.push(problem("body.blocks", "limit", `${body.tabs ? `tab ${t + 1}` : "a board"} may run at most ${BOARD_MAX_QUERIES} queries; it runs ${n + shared}`));
    });
  } else {
    const r = checkView(body, "body", ctx);
    for (const t of r.touched) touched.add(t);
    for (const x of r.intents) intents.add(x);
    out.columns = r.columns;
  }
  out.touched = [...touched];

  for (const r of draft.manifest.reads)
    if (!touched.has(r)) P.push(problem("manifest.reads", "unused_read", `declares ${r} but never reads it; list exactly what the query touches`));
  for (const i of intents)
    if (m.intents[i] && !draft.manifest.acts.includes(i)) P.push(problem("manifest.acts", "undeclared_act", `invokes ${i}, which the manifest does not declare`));
  for (const a of draft.manifest.acts) if (!intents.has(a)) P.push(problem("manifest.acts", "unused_read", `declares ${a} but never invokes it`));

  // Locales (I16): the default locale is required by the card; missing others fall back.
  if (!body.title[m.defaultLocale]) P.push(problem("body.title", "locale", `title needs a ${m.defaultLocale} entry`));
  for (const l of m.locales) if (!body.title[l]) out.warnings.push(problem("body.title", "locale", `no ${l} title; ${m.defaultLocale} is shown instead`));

  return dedupe(out, true);
}

function dedupe(out: DraftValidation, done = false): DraftValidation {
  const seen = new Set<string>();
  out.problems = out.problems.filter((p) => {
    const k = `${p.path}|${p.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  out.ok = done && out.problems.length === 0;
  return out;
}
