import { nest, own, problem, type Problem, type Role } from "@bisque/core";
import { canAct, type ContractManifest, type FieldType } from "@bisque/contract";
import { periodProblems, validateIR, zodProblems, type Column } from "@bisque/ir";
import { DraftSchema, type ArgExpr, type Draft, type Spec } from "./schema";

export type DraftValidation = {
  ok: boolean;
  problems: Problem[];
  /** Non-blocking: shown in the card, not sent for repair. */
  warnings: Problem[];
  draft?: Draft;
  columns: Record<string, Column>;
  touched: string[];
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

function paramTypes(spec: Spec, m: ContractManifest): Record<string, FieldType | "any"> {
  const out: Record<string, FieldType | "any"> = {};
  for (const [name, p] of Object.entries(spec.params ?? {})) {
    if ("bind" in p) out[name] = own(m.context, p.bind.slice("host.context.".length))?.type.type ?? "any";
    else out[name] = p.control === "slider" ? "number" : p.control === "toggle" ? "boolean" : "any";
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
      return spec.encode.columns.map((c, i) => ({ path: `encode.columns.${i}.field`, col: c.field, numeric: c.bar || undefined }));
    case "pie":
      return [
        { path: "encode.label", col: spec.encode.label },
        { path: "encode.value", col: spec.encode.value, numeric: true },
      ];
    case "scatter":
      return [
        { path: "encode.x", col: spec.encode.x, numeric: true },
        { path: "encode.y", col: spec.encode.y, numeric: true },
        ...(spec.encode.label ? [{ path: "encode.label", col: spec.encode.label }] : []),
        ...(spec.encode.series ? [{ path: "encode.series", col: spec.encode.series }] : []),
      ];
    case "heatmap":
      return [
        { path: "encode.x", col: spec.encode.x },
        { path: "encode.y", col: spec.encode.y },
        { path: "encode.value", col: spec.encode.value, numeric: true },
      ];
    case "stats":
      return spec.encode.items.map((x, i) => ({ path: `encode.items.${i}.value`, col: x.value, numeric: true }));
    case "form":
      return spec.encode.fields.flatMap((f, i) =>
        f.options
          ? [{ path: `encode.fields.${i}.options.value`, col: f.options.value }, ...(f.options.label ? [{ path: `encode.fields.${i}.options.label`, col: f.options.label }] : [])]
          : [],
      );
    case "grid":
    case "actionTable":
      return [{ path: "encode.rowKey", col: e.rowKey as string }, ...(e.columns as { field: string }[]).map((c, i) => ({ path: `encode.columns.${i}.field`, col: c.field }))];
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
  if (spec.component === "form") intents.add(spec.encode.intent);
  return { intents: [...intents], navigations: spec.onClick ? [spec.onClick.navigate] : [] };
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
  const spec = draft.body;

  // Placement (S): the slot must exist and accept this kind.
  const slot = own(m.slots, draft.placement.slot);
  if (!slot) P.push(problem("placement.slot", "unknown_slot", `unknown slot "${draft.placement.slot}" (slots: ${Object.keys(m.slots).join(", ")})`));
  else {
    const asPage = slot.accepts.includes("page") && !slot.accepts.includes("spec");
    if (!asPage && !slot.accepts.includes("spec")) P.push(problem("placement.slot", "slot_kind", `slot ${draft.placement.slot} does not accept specs`));
    if (asPage && !draft.placement.label?.[m.defaultLocale]) P.push(problem("placement.label", "schema", `a page in ${draft.placement.slot} needs a label in ${m.defaultLocale}`));
  }

  // Params: bindings must name context the slot actually provides (I5).
  for (const [name, p] of Object.entries(spec.params ?? {})) {
    if ("bind" in p) {
      const key = p.bind.slice("host.context.".length);
      if (!own(m.context, key)) P.push(problem(`body.params.${name}.bind`, "context", `the host declares no context "${key}"`));
      else if (slot && !slot.context.includes(key))
        P.push(
          problem(`body.params.${name}.bind`, "context", `slot ${draft.placement.slot} does not provide context "${key}" (it provides: ${slot.context.join(", ") || "nothing"})`),
        );
    } else if (p.control === "slider" && (p.min >= p.max || p.default < p.min || p.default > p.max)) {
      P.push(problem(`body.params.${name}`, "schema", "slider needs min < max and a default between them"));
    }
  }

  // Data (Q): validated with the manifest's reads and the user's role (P2).
  const v = validateIR(spec.data, m, { reads: draft.manifest.reads, role: opts.role, params: paramTypes(spec, m) });
  P.push(...nest("body.data", v.problems));
  out.columns = v.columns;
  out.touched = v.touched;
  for (const r of draft.manifest.reads)
    if (!v.touched.includes(r)) P.push(problem("manifest.reads", "unused_read", `declares ${r} but never reads it; list exactly what the query touches`));

  // Encode: every referenced column must be an output column of the query.
  if (v.ir) {
    for (const { path, col, numeric } of encodeColumns(spec)) {
      const c = v.columns[col];
      if (!c) P.push(problem(`body.${path}`, "encode", `"${col}" is not a column of the query (columns: ${Object.keys(v.columns).join(", ")})`));
      else if (numeric && c.type !== "number") P.push(problem(`body.${path}`, "encode", `"${col}" must be a number column`));
    }
    if (spec.component === "kpi" && v.ir.groupBy?.length) P.push(problem("body.data.groupBy", "encode", "a KPI shows one number; remove groupBy"));
    if (spec.component === "stats" && v.ir.groupBy?.length) P.push(problem("body.data.groupBy", "encode", "stats show one row of measures; remove groupBy"));
    // "Vs last month": the previous period must be findable by moving one of the query's own date filters.
    const cmp = spec.component === "kpi" || spec.component === "stats" ? spec.encode.compare : undefined;
    if (cmp) P.push(...nest("body.encode.compare", periodProblems(v.ir, cmp.field, m)));
    if (spec.component === "heatmap" && spec.encode.x === spec.encode.y) P.push(problem("body.encode.y", "encode", "x and y must differ"));
    if (spec.component === "scatter" && spec.encode.x === spec.encode.y) P.push(problem("body.encode.y", "encode", "x and y must differ"));
    // Highlight rules compare like a filter: order only on numbers and dates, and a value of the column's kind.
    const columnsWithRules = spec.component === "table" || spec.component === "grid" || spec.component === "actionTable" ? spec.encode.columns : [];
    columnsWithRules.forEach((col, i) =>
      (col.highlight ?? []).forEach((h, j) => {
        const c = own(v.columns, col.field);
        if (!c) return;
        const path = `body.encode.columns.${i}.highlight.${j}`;
        const ordered = ["<", "<=", ">", ">="].includes(h.op);
        if (ordered && !["number", "date", "datetime"].includes(c.type)) P.push(problem(`${path}.op`, "type", `${col.field} is ${c.type}; ${h.op} needs a number or date column`));
        if (c.type === "number" && typeof h.value !== "number") P.push(problem(`${path}.value`, "type", `${col.field} is a number column; compare with a number`));
      }),
    );
    if (spec.component === "sankey" && spec.encode.source === spec.encode.target) P.push(problem("body.encode.target", "encode", "source and target must differ"));
  }

  // Acts (I): every invoked intent must be declared in the manifest, exist, and be allowed (P3).
  const { intents, navigations } = invoked(spec);
  for (const i of intents) {
    if (!own(m.intents, i)) P.push(problem("body", "unknown_intent", `unknown intent "${i}" (intents: ${Object.keys(m.intents).join(", ") || "none"})`));
    else if (!draft.manifest.acts.includes(i)) P.push(problem("manifest.acts", "undeclared_act", `invokes ${i}, which the manifest does not declare`));
    else if (!canAct(m, opts.role, i)) P.push(problem("manifest.acts", "role_denied", `role ${opts.role} cannot use ${i}`));
  }
  for (const a of draft.manifest.acts) if (!intents.includes(a)) P.push(problem("manifest.acts", "unused_read", `declares ${a} but never invokes it`));
  for (const n of navigations)
    if (!own(m.navigation, n))
      P.push(problem("body.onClick.navigate", "unknown_intent", `unknown navigation "${n}" (navigations: ${Object.keys(m.navigation).join(", ") || "none"})`));

  // Arguments: names must exist in the intent's schema; references must resolve.
  const inputs = new Set(spec.component === "actionTable" ? (spec.encode.inputs ?? []).map((x) => x.name) : spec.component === "form" ? spec.encode.fields.map((x) => x.name) : []);
  const checkArgs = (args: Record<string, ArgExpr>, schema: Record<string, unknown> | undefined, path: string, extra: string[] = []) => {
    const props = Object.keys((schema?.properties ?? {}) as Record<string, unknown>);
    const required = ((schema?.required ?? []) as string[]).filter((r) => !extra.includes(r));
    for (const k of Object.keys(args)) if (!props.includes(k)) P.push(problem(`${path}.${k}`, "schema", `unknown argument "${k}" (arguments: ${props.join(", ")})`));
    for (const r of required) if (!(r in args)) P.push(problem(path, "schema", `missing argument "${r}"`));
    const refs: Parameters<typeof argRefs>[2] = [];
    for (const [k, e] of Object.entries(args)) argRefs(e, `${path}.${k}`, refs);
    for (const r of refs) {
      if (r.kind === "field" && !v.columns[r.name]) P.push(problem(r.path, "encode", `"${r.name}" is not a column of the query`));
      if (r.kind === "input" && !inputs.has(r.name)) P.push(problem(r.path, "encode", `"${r.name}" is not a declared row input`));
      if (r.kind === "param" && !own(spec.params, r.name)) P.push(problem(r.path, "unknown_param", `param "${r.name}" is not declared`));
    }
  };
  if (spec.component === "actionTable") checkArgs(spec.encode.action.args, own(m.intents, spec.encode.action.intent)?.args, "body.encode.action.args");
  if (spec.component === "grid")
    spec.encode.columns.forEach((c, i) => c.edit && checkArgs(c.edit.args, own(m.intents, c.edit.intent)?.args, `body.encode.columns.${i}.edit.args`, [c.edit.value]));
  if (spec.onClick) checkArgs(spec.onClick.args, own(m.navigation, spec.onClick.navigate)?.args, "body.onClick.args");
  if (spec.component === "form") {
    checkArgs(spec.encode.args, own(m.intents, spec.encode.intent)?.args, "body.encode.args");
    // A form has no row: its arguments come from its fields, params, literals and today.
    const refs: Parameters<typeof argRefs>[2] = [];
    for (const [k, e] of Object.entries(spec.encode.args)) argRefs(e, `body.encode.args.${k}`, refs);
    for (const r of refs) if (r.kind === "field") P.push(problem(r.path, "encode", "a form has no row; use { input } for a field of the form"));
    spec.encode.fields.forEach((f, i) => {
      if (f.type === "select" && !f.options) P.push(problem(`body.encode.fields.${i}.options`, "schema", "a select field names the query column it offers"));
      if (f.type !== "select" && f.options) P.push(problem(`body.encode.fields.${i}.options`, "schema", "only select fields take options"));
    });
    const names = spec.encode.fields.map((f) => f.name);
    if (new Set(names).size !== names.length) P.push(problem("body.encode.fields", "schema", "field names must differ"));
  }

  // Locales (I16): the default locale is required by the card; missing others fall back.
  if (!spec.title[m.defaultLocale]) P.push(problem("body.title", "locale", `title needs a ${m.defaultLocale} entry`));
  for (const l of m.locales) if (!spec.title[l]) out.warnings.push(problem("body.title", "locale", `no ${l} title; ${m.defaultLocale} is shown instead`));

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
