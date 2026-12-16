import { z } from "zod";
import { problem, type Problem } from "@bisquejs/core";

/**
 * Arithmetic a spec may compute in the browser: computed columns (`derive`),
 * metric cards and what-if series. Pure data, like the query IR: a tree of
 * numbers, references and a fixed set of operators, with no names to call,
 * no text, no loops and a bounded size. It cannot read anything the query
 * did not, and it cannot write.
 *
 *   { "pct": [{ "col": "net" }, { "col": "revenue" }] }       net as % of revenue
 *   { "ceil": { "div": [{ "param": "fixed" }, { "col": "margin" }] } }
 *   { "daysSince": "due_date" }                               days since a date column
 */
export type Expr =
  | number
  | { col: string }
  | { param: string }
  | { add: Expr[] }
  | { sub: [Expr, Expr] }
  | { mul: Expr[] }
  | { div: [Expr, Expr] }
  | { pct: [Expr, Expr] }
  | { min: Expr[] }
  | { max: Expr[] }
  | { abs: Expr }
  | { round: Expr }
  | { ceil: Expr }
  | { floor: Expr }
  | { positive: Expr }
  | { daysSince: string }
  | { daysUntil: string };

export const EXPR_MAX_DEPTH = 8;
export const EXPR_MAX_NODES = 64;

const Ident = z
  .string()
  .regex(/^[A-Za-z_][\w.]*$/)
  .max(80);

export const ExprSchema: z.ZodType<Expr> = z.lazy(() =>
  z.union([
    z.number().finite(),
    z.object({ col: Ident }).strict(),
    z.object({ param: Ident }).strict(),
    z.object({ add: z.array(ExprSchema).min(2).max(8) }).strict(),
    z.object({ sub: z.tuple([ExprSchema, ExprSchema]) }).strict(),
    z.object({ mul: z.array(ExprSchema).min(2).max(8) }).strict(),
    z.object({ div: z.tuple([ExprSchema, ExprSchema]) }).strict(),
    z.object({ pct: z.tuple([ExprSchema, ExprSchema]) }).strict(),
    z.object({ min: z.array(ExprSchema).min(2).max(8) }).strict(),
    z.object({ max: z.array(ExprSchema).min(2).max(8) }).strict(),
    z.object({ abs: ExprSchema }).strict(),
    z.object({ round: ExprSchema }).strict(),
    z.object({ ceil: ExprSchema }).strict(),
    z.object({ floor: ExprSchema }).strict(),
    /** The value when it is above zero, else empty: break-even units only exist when each unit earns something. */
    z.object({ positive: ExprSchema }).strict(),
    z.object({ daysSince: Ident }).strict(),
    z.object({ daysUntil: Ident }).strict(),
  ]),
);

type Op = "add" | "sub" | "mul" | "div" | "pct" | "min" | "max" | "abs" | "round" | "ceil" | "floor" | "positive";
const LIST_OPS = ["add", "sub", "mul", "div", "pct", "min", "max"] as const;
const UNARY_OPS = ["abs", "round", "ceil", "floor", "positive"] as const;

function opOf(e: Exclude<Expr, number>): Op | "col" | "param" | "daysSince" | "daysUntil" {
  return Object.keys(e)[0] as never;
}

/** What an expression may refer to, by name: column → type, param → type. */
export type ExprScope = {
  columns: Record<string, { type: string }>;
  params: Record<string, string>;
};

/** Every reference in an expression, for manifests and describers. */
export function exprRefs(e: Expr, out: { cols: string[]; params: string[] } = { cols: [], params: [] }) {
  if (typeof e === "number") return out;
  const op = opOf(e);
  if (op === "col") out.cols.push((e as { col: string }).col);
  else if (op === "param") out.params.push((e as { param: string }).param);
  else if (op === "daysSince" || op === "daysUntil") out.cols.push((e as Record<string, string>)[op]);
  else if ((LIST_OPS as readonly string[]).includes(op)) for (const x of (e as Record<string, Expr[]>)[op]) exprRefs(x, out);
  else exprRefs((e as Record<string, Expr>)[op], out);
  return out;
}

/**
 * Checks size, depth and references. Columns must be numbers (dates for
 * daysSince/daysUntil); params must be numbers. The schema has already
 * checked the shape.
 */
export function checkExpr(e: Expr, scope: ExprScope, path: string): Problem[] {
  const out: Problem[] = [];
  let nodes = 0;
  const walk = (x: Expr, p: string, depth: number) => {
    nodes++;
    if (depth > EXPR_MAX_DEPTH) return void out.push(problem(p, "schema", `a formula may nest at most ${EXPR_MAX_DEPTH} levels`));
    if (typeof x === "number") return;
    const op = opOf(x);
    if (op === "col") {
      const name = (x as { col: string }).col;
      const c = scope.columns[name];
      if (!c) out.push(problem(`${p}.col`, "encode", `"${name}" is not a column here (columns: ${Object.keys(scope.columns).join(", ") || "none"})`));
      else if (c.type !== "number") out.push(problem(`${p}.col`, "type", `"${name}" is ${c.type}; formulas use number columns (daysSince/daysUntil for dates)`));
      return;
    }
    if (op === "param") {
      const name = (x as { param: string }).param;
      const t = scope.params[name];
      if (!t) out.push(problem(`${p}.param`, "unknown_param", `param "${name}" is not declared`));
      else if (t !== "number" && t !== "any") out.push(problem(`${p}.param`, "type", `param "${name}" is not a number`));
      return;
    }
    if (op === "daysSince" || op === "daysUntil") {
      const name = (x as Record<string, string>)[op];
      const c = scope.columns[name];
      if (!c) out.push(problem(`${p}.${op}`, "encode", `"${name}" is not a column here`));
      else if (c.type !== "date" && c.type !== "datetime") out.push(problem(`${p}.${op}`, "type", `${op} needs a date column; "${name}" is ${c.type}`));
      return;
    }
    if ((LIST_OPS as readonly string[]).includes(op)) (x as Record<string, Expr[]>)[op].forEach((y, i) => walk(y, `${p}.${op}.${i}`, depth + 1));
    else if ((UNARY_OPS as readonly string[]).includes(op)) walk((x as Record<string, Expr>)[op], `${p}.${op}`, depth + 1);
  };
  walk(e, path, 1);
  if (nodes > EXPR_MAX_NODES) out.push(problem(path, "schema", `a formula may have at most ${EXPR_MAX_NODES} parts`));
  return out;
}

const DAY = 86_400_000;
function dayNumber(v: unknown): number | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(v)) return null;
  const t = Date.parse(`${v.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(t) ? null : Math.round(t / DAY);
}

/** Rounds away float noise (0.1 + 0.2), as the executor does for sums. */
const clean = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * Evaluates an expression. Null in, null out: a missing value, a division by
 * zero or a non-finite result gives null, never a made-up number. min and max
 * skip empty inputs (null only when all are empty).
 */
export function evalExpr(e: Expr, env: { row: Record<string, unknown>; params: Record<string, unknown>; today: string }): number | null {
  const ev = (x: Expr): number | null => {
    if (typeof x === "number") return x;
    const op = opOf(x);
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
    switch (op) {
      case "col":
        return num(env.row[(x as { col: string }).col]);
      case "param":
        return num(env.params[(x as { param: string }).param]);
      case "daysSince":
      case "daysUntil": {
        const d = dayNumber(env.row[(x as Record<string, string>)[op]]);
        const t = dayNumber(env.today);
        if (d === null || t === null) return null;
        return op === "daysSince" ? t - d : d - t;
      }
    }
    if ((UNARY_OPS as readonly string[]).includes(op)) {
      const v = ev((x as Record<string, Expr>)[op]);
      if (v === null) return null;
      if (op === "positive") return v > 0 ? v : null;
      return op === "abs" ? Math.abs(v) : op === "round" ? Math.round(v) : op === "ceil" ? Math.ceil(clean(v)) : Math.floor(clean(v));
    }
    const vals = (x as Record<string, Expr[]>)[op].map(ev);
    // min and max skip empty values, as Postgres GREATEST and LEAST do; everything else is empty if any input is.
    if (op === "min" || op === "max") {
      const present = vals.filter((v): v is number => v !== null);
      return present.length ? (op === "min" ? Math.min(...present) : Math.max(...present)) : null;
    }
    if (vals.some((v) => v === null)) return null;
    const ns = vals as number[];
    switch (op) {
      case "add":
        return ns.reduce((a, b) => a + b, 0);
      case "sub":
        return ns[0] - ns[1];
      case "mul":
        return ns.reduce((a, b) => a * b, 1);
      case "div":
        return ns[1] === 0 ? null : ns[0] / ns[1];
      case "pct":
        return ns[1] === 0 ? null : (ns[0] / ns[1]) * 100;
    }
    return null;
  };
  const v = ev(e);
  return v === null || !Number.isFinite(v) ? null : clean(v);
}

/** Plain-language text for a formula, for the describer (Invariant 4). */
export function describeExpr(e: Expr, label: (col: string) => string, paramLabel: (p: string) => string): string {
  const d = (x: Expr, top = false): string => {
    if (typeof x === "number") return x.toLocaleString("en");
    const op = opOf(x);
    const wrap = (s: string) => (top ? s : `(${s})`);
    switch (op) {
      case "col":
        return label((x as { col: string }).col);
      case "param":
        return paramLabel((x as { param: string }).param);
      case "daysSince":
        return `days since ${label((x as { daysSince: string }).daysSince)}`;
      case "daysUntil":
        return `days until ${label((x as { daysUntil: string }).daysUntil)}`;
      case "add":
        return wrap((x as { add: Expr[] }).add.map((y) => d(y)).join(" + "));
      case "sub":
        return wrap(`${d((x as { sub: Expr[] }).sub[0])} − ${d((x as { sub: Expr[] }).sub[1])}`);
      case "mul":
        return wrap((x as { mul: Expr[] }).mul.map((y) => d(y)).join(" × "));
      case "div":
        return wrap(`${d((x as { div: Expr[] }).div[0])} ÷ ${d((x as { div: Expr[] }).div[1])}`);
      case "pct":
        return `${d((x as { pct: Expr[] }).pct[0])} as % of ${d((x as { pct: Expr[] }).pct[1])}`;
      case "min":
        return `the lower of ${(x as { min: Expr[] }).min.map((y) => d(y, true)).join(", ")}`;
      case "max":
        return `the higher of ${(x as { max: Expr[] }).max.map((y) => d(y, true)).join(", ")}`;
      case "abs":
        return `size of ${d((x as { abs: Expr }).abs)}`;
      case "round":
        return `${d((x as { round: Expr }).round, true)}, rounded`;
      case "ceil":
        return `${d((x as { ceil: Expr }).ceil, true)}, rounded up`;
      case "floor":
        return `${d((x as { floor: Expr }).floor, true)}, rounded down`;
      case "positive":
        return `${d((x as { positive: Expr }).positive, true)} (only when above zero)`;
    }
    return "";
  };
  return d(e, true);
}
