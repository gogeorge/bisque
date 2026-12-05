import { addDaysIso, type Row } from "@crasi/bisque-ir";
import type { ArgExpr } from "./schema";

export type ArgScope = {
  row?: Row;
  inputs?: Record<string, unknown>;
  params?: Record<string, unknown>;
  today?: string;
};

/** Evaluates an argument expression against the row the user acted on. */
export function evalArg(e: ArgExpr, s: ArgScope): unknown {
  if ("field" in e) return s.row?.[e.field] ?? null;
  if ("input" in e) return s.inputs?.[e.input] ?? null;
  if ("param" in e) return s.params?.[e.param] ?? null;
  if ("literal" in e) return e.literal;
  if ("today" in e) return addDaysIso(s.today ?? new Date().toISOString().slice(0, 10), e.today);
  if ("template" in e) return e.template.replace(/\{([^}]+)\}/g, (_, k: string) => String(s.row?.[k] ?? "")).slice(0, 200);
  return e.list.map((x) => evalArg(x, s));
}

export function evalArgs(args: Record<string, ArgExpr>, s: ArgScope): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).map(([k, e]) => [k, evalArg(e, s)]));
}
