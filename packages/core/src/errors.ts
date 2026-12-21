/**
 * A structured problem. Validators return lists of these rather than throwing,
 * because the conductor feeds them straight back to the model for its one
 * repair turn, and a model recovers from "limit must be at most 400" but not
 * from a stack trace.
 */
export type Problem = {
  /** Dotted path into the checked object, e.g. `body.data.join.0.to`. Empty for the whole object. */
  path: string;
  code: ProblemCode;
  message: string;
};

export type ProblemCode =
  | "schema"
  | "unknown_resource"
  | "unknown_field"
  | "undeclared_join"
  | "undeclared_read"
  | "unused_read"
  | "role_denied"
  | "limit"
  | "type"
  | "unknown_intent"
  | "undeclared_act"
  | "unknown_param"
  | "unknown_slot"
  | "unknown_hook"
  | "unknown_layout"
  | "slot_kind"
  | "context"
  | "encode"
  | "unsafe_text"
  | "deferred"
  | "scope"
  | "locale";

export class BisqueError extends Error {
  readonly problems: Problem[];
  constructor(message: string, problems: Problem[] = []) {
    super(problems.length ? `${message}: ${problems.map((p) => `${p.path || "(root)"}: ${p.message}`).join("; ")}` : message);
    this.name = "BisqueError";
    this.problems = problems;
  }
}

export function problem(path: string, code: ProblemCode, message: string): Problem {
  return { path, code, message };
}

/** Prefix every problem's path, for validators that delegate to a nested validator. */
export function nest(prefix: string, problems: Problem[]): Problem[] {
  return problems.map((p) => ({ ...p, path: p.path ? `${prefix}.${p.path}` : prefix }));
}

export function formatProblems(problems: Problem[]): string {
  return problems.map((p) => `- ${p.path || "(root)"}: ${p.message}`).join("\n");
}
