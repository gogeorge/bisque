import type { z } from "zod";
import { MAX_ROWS, problem, type Problem, type Role } from "@bisquejs/core";
import { canRead, type ContractManifest, type FieldDescriptor, type FieldType } from "@bisquejs/contract";
import { IRSchema, measureOf, type Bucket, type IR, type IRCond, type IRValue } from "./schema";

export type Column = FieldDescriptor & {
  /** The resource and field the column comes from; absent for measures. */
  source?: { resource: string; field: string };
  measure?: { agg: string; of: string; filtered?: boolean };
  /** Set when a date column is grouped by calendar period (`bucket`). */
  bucket?: Bucket;
  /** Set for a column a spec computes from other columns (`derive`); never from the query. */
  derived?: boolean;
  /** Display format hint for computed and merged columns. */
  format?: "number" | "money" | "percent" | "date" | "month" | "text";
};

export type IRValidation = {
  ok: boolean;
  problems: Problem[];
  ir?: IR;
  /** Every resource the query touches: scan + join targets (Proposition 1). */
  touched: string[];
  /** Output columns by name, as written in the IR. */
  columns: Record<string, Column>;
  /** Params the query refers to. */
  params: string[];
};

export type IRValidateOptions = {
  /** The artifact manifest's declared reads. Every touched resource must be in it. */
  reads?: string[];
  role?: Role;
  /** Declared params and their types. When given, every `{param}` must be in it. */
  params?: Record<string, FieldType | "any">;
  maxLimit?: number;
};

export function zodProblems(err: z.ZodError, prefix = ""): Problem[] {
  return err.issues.map((i) => problem([prefix, ...i.path.map(String)].filter(Boolean).join("."), "schema", i.message));
}

type Scope = { scan: string; resources: Set<string> };

export function resolveField(m: ContractManifest, scope: Scope, name: string): { resource: string; field: string; desc: FieldDescriptor } | string {
  const dot = name.indexOf(".");
  const [resource, field] = dot < 0 ? [scope.scan, name] : [name.slice(0, dot), name.slice(dot + 1)];
  if (!scope.resources.has(resource)) {
    return m.resources[resource] ? `"${resource}" is not joined; add a join along a declared reference to use ${name}` : `unknown resource "${resource}"`;
  }
  const desc = m.resources[resource]?.fields[field];
  if (!desc) {
    const known = Object.keys(m.resources[resource]?.fields ?? {}).join(", ");
    return dot < 0 && scope.resources.size > 1
      ? `"${field}" is not a field of ${resource}; qualify fields of joined resources, e.g. products.name (fields of ${resource}: ${known})`
      : `"${field}" is not a field of ${resource} (fields: ${known})`;
  }
  return { resource, field, desc };
}

const ORDERABLE: FieldType[] = ["number", "date", "datetime", "string", "enum"];

export function validateIR(input: unknown, m: ContractManifest, opts: IRValidateOptions = {}): IRValidation {
  const out: IRValidation = { ok: false, problems: [], touched: [], columns: {}, params: [] };
  const parsed = IRSchema.safeParse(input);
  if (!parsed.success) {
    out.problems = zodProblems(parsed.error);
    return out;
  }
  const ir = parsed.data;
  out.ir = ir;
  const P = out.problems;
  const scanRes = m.resources[ir.scan];
  if (!scanRes) {
    P.push(problem("scan", "unknown_resource", `unknown resource "${ir.scan}" (resources: ${Object.keys(m.resources).join(", ")})`));
    return out;
  }
  const scope: Scope = { scan: ir.scan, resources: new Set([ir.scan]) };
  (ir.join ?? []).forEach((j, i) => {
    const on = resolveField(m, scope, j.on);
    if (typeof on === "string") return P.push(problem(`join.${i}.on`, "unknown_field", on));
    if (!m.resources[j.to]) return P.push(problem(`join.${i}.to`, "unknown_resource", `unknown resource "${j.to}"`));
    if (on.desc.ref !== j.to)
      return P.push(
        problem(`join.${i}`, "undeclared_join", on.desc.ref ? `${j.on} references ${on.desc.ref}, not ${j.to}` : `${j.on} is not a declared reference, so it cannot be joined`),
      );
    if (scope.resources.has(j.to)) return P.push(problem(`join.${i}.to`, "undeclared_join", `${j.to} is already in the query; each resource can be joined once`));
    scope.resources.add(j.to);
  });
  out.touched = [...scope.resources];

  const params = new Set<string>();
  const checkValue = (path: string, v: IRValue, desc: FieldDescriptor) => {
    const scalars = Array.isArray(v) ? v : [v];
    for (const s of scalars) {
      if (s && typeof s === "object" && "param" in s) {
        params.add(s.param);
        if (opts.params && !(s.param in opts.params)) P.push(problem(path, "unknown_param", `param "${s.param}" is not declared in the spec's params`));
      } else if (s && typeof s === "object" && "today" in s) {
        if (desc.type !== "date" && desc.type !== "datetime") P.push(problem(path, "type", "{today: n} compares only with date fields"));
      } else if (s !== null && desc.type === "number" && typeof s !== "number") P.push(problem(path, "type", "this field is a number"));
      else if (s !== null && desc.type === "enum" && !desc.enum!.includes(String(s))) P.push(problem(path, "type", `must be one of ${desc.enum!.join(", ")}`));
    }
  };

  const checkCond = (c: IRCond, path: string, allowMatch: boolean) => {
    const f = resolveField(m, scope, c[0]);
    if (typeof f === "string") return P.push(problem(`${path}.0`, "unknown_field", f));
    const op = c[1];
    if (op === "isNull" || op === "notNull") return;
    const v = c[2] as IRValue;
    if ((op === "in" || op === "notIn") && !Array.isArray(v)) P.push(problem(`${path}.2`, "type", `${op} takes a list`));
    if (["<", "<=", ">", ">="].includes(op) && !ORDERABLE.includes(f.desc.type))
      P.push(problem(`${path}.1`, "type", `${c[0]} is ${f.desc.type} and cannot be compared with ${op}`));
    if (op === "match") {
      if (!allowMatch) return P.push(problem(`${path}.1`, "type", "match is for the query's own where; filter a measure with =, in or a comparison"));
      if (f.desc.type !== "string") P.push(problem(`${path}.1`, "type", "match works on text fields such as names"));
      const lits = Array.isArray(v) ? v : [v];
      if (!lits.length || lits.some((x) => typeof x !== "string")) P.push(problem(`${path}.2`, "type", "match takes one name or a list of names"));
      return;
    }
    checkValue(`${path}.2`, v, f.desc);
  };
  (ir.where ?? []).forEach((c, i) => checkCond(c, `where.${i}`, true));

  const columns: Record<string, Column> = {};
  const addColumn = (name: string, path: string) => {
    const f = resolveField(m, scope, name);
    if (typeof f === "string") return void P.push(problem(path, "unknown_field", f));
    columns[name] = { ...f.desc, source: { resource: f.resource, field: f.field } };
  };
  const grouping = !!(ir.groupBy?.length || ir.measures?.length);
  if (ir.select?.length && grouping) P.push(problem("select", "schema", "use select without groupBy/measures, or groupBy/measures without select"));
  if (!ir.select?.length && !grouping) P.push(problem("", "schema", "a query must select fields, or group and measure"));
  (ir.groupBy ?? []).forEach((g, i) => addColumn(g, `groupBy.${i}`));
  (ir.select ?? []).forEach((s, i) => addColumn(s, `select.${i}`));
  for (const [name, period] of Object.entries(ir.bucket ?? {})) {
    const col = columns[name];
    if (!col) {
      P.push(problem(`bucket.${name}`, "unknown_field", `bucket names a field of groupBy or select (${[...(ir.groupBy ?? []), ...(ir.select ?? [])].join(", ") || "none"})`));
      continue;
    }
    if (col.type !== "date" && col.type !== "datetime") {
      P.push(problem(`bucket.${name}`, "type", `${name} is ${col.type}; only date fields can be grouped by ${period}`));
      continue;
    }
    columns[name] = { ...col, type: "date", bucket: period };
  }
  (ir.measures ?? []).forEach((raw, i) => {
    const { agg, field, as, where } = measureOf(raw);
    const path = `measures.${i}`;
    (where ?? []).forEach((c, j) => checkCond(c, `${path}.where.${j}`, false));
    if (!/^[a-z_][a-z0-9_]*$/i.test(as)) P.push(problem(`${path}.as`, "schema", "measure names are simple identifiers like value"));
    if (columns[as]) P.push(problem(`${path}.as`, "schema", `"${as}" is already a column`));
    if (agg === "count" && field === "*") {
      columns[as] = { type: "number", nullable: false, measure: { agg, of: "*", ...(where ? { filtered: true } : {}) } };
      return;
    }
    const f = resolveField(m, scope, field);
    if (typeof f === "string") return P.push(problem(`${path}.${agg}`, "unknown_field", f));
    if ((agg === "sum" || agg === "avg") && f.desc.type !== "number") P.push(problem(`${path}.${agg}`, "type", `${agg} needs a number field; ${field} is ${f.desc.type}`));
    if ((agg === "min" || agg === "max") && !ORDERABLE.includes(f.desc.type)) P.push(problem(`${path}.${agg}`, "type", `${agg} needs a number or date field`));
    const type: FieldType = agg === "count" || agg === "countDistinct" || agg === "sum" || agg === "avg" ? "number" : f.desc.type;
    columns[as] = {
      type,
      nullable: agg === "min" || agg === "max" || agg === "avg",
      label: agg === "min" || agg === "max" ? f.desc.label : undefined,
      unit: agg === "sum" || agg === "avg" || agg === "min" || agg === "max" ? f.desc.unit : undefined,
      measure: { agg, of: field, ...(where ? { filtered: true } : {}) },
    };
  });
  out.columns = columns;

  (ir.orderBy ?? []).forEach(([col], i) => {
    if (!columns[col]) P.push(problem(`orderBy.${i}.0`, "unknown_field", `order by an output column (${Object.keys(columns).join(", ") || "none"})`));
  });

  const cap = Math.min(scanRes.cap ?? MAX_ROWS, MAX_ROWS, opts.maxLimit ?? MAX_ROWS);
  if (ir.limit < 1 || ir.limit > cap) P.push(problem("limit", "limit", `limit must be between 1 and ${cap}`));

  for (const r of out.touched) {
    if (opts.reads && !opts.reads.includes(r)) P.push(problem("", "undeclared_read", `reads ${r}, which the manifest does not declare`));
    if (opts.role && !canRead(m, opts.role, r)) P.push(problem("", "role_denied", `role ${opts.role} cannot read ${r}`));
  }
  out.params = [...params];
  out.ok = P.length === 0;
  return out;
}

/** Resources an IR touches, without full validation. Used by the bridge's manifest gate. */
export function touched(ir: Pick<IR, "scan" | "join">): string[] {
  return [ir.scan, ...(ir.join ?? []).map((j) => j.to)];
}
