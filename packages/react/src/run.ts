import { useEffect, useMemo, useState } from "react";
import { previousPeriod, type Column, type IR, type QueryResult } from "@bisque/ir";
import { validateDraft, type Draft, type DraftValidation, type Spec } from "@bisque/spec";
import { useBisque } from "./provider";

/**
 * Param values for one render: binds follow host context, controls start at
 * their default unless the user moved them.
 */
export function paramValues(spec: Spec, context: Record<string, unknown>, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, p] of Object.entries(spec.params ?? {})) {
    if ("bind" in p) out[name] = context[p.bind.slice("host.context.".length)] ?? null;
    else out[name] = name in overrides ? overrides[name] : p.default;
  }
  return out;
}

/** The previous-period comparison a headline number asks for, if any. */
export function compareOf(spec: Spec) {
  return spec.component === "kpi" || spec.component === "stats" ? spec.encode.compare : undefined;
}

/** Context keys a spec needs from the page that the page has not provided. */
export function missingContext(spec: Spec, context: Record<string, unknown>): string[] {
  return Object.values(spec.params ?? {})
    .filter((p): p is { bind: string } => "bind" in p)
    .map((p) => p.bind.slice("host.context.".length))
    .filter((k) => context[k] == null);
}

export type QueryState = {
  validation: DraftValidation;
  result?: QueryResult;
  /**
   * For a number with `compare`: the same query one period earlier. Absent
   * while it runs, or when the period's filter values are not dates it can
   * move (then no comparison is shown, rather than a wrong one).
   */
  previous?: QueryResult;
  columns: Record<string, Column>;
  params: Record<string, unknown>;
  error?: string;
  loading: boolean;
};

/**
 * Host validation, then the query, for one draft. Validation runs on every
 * render of a saved artifact as well as on proposals: the host validator is
 * the authority (P2), and a contract change can break an artifact that was
 * fine yesterday.
 */
export function useDraftQuery(draft: Draft, context: Record<string, unknown>, overrides: Record<string, unknown> = {}): QueryState {
  const { manifest, executor, identity, today, dataVersion } = useBisque();
  const role = identity().role;
  const validation = useMemo(() => validateDraft(draft, manifest, { role }), [draft, manifest, role]);
  const params = paramValues(draft.body, context, overrides);
  const paramKey = JSON.stringify(params);
  const [state, setState] = useState<{ key: string; result?: QueryResult; previous?: QueryResult; error?: string } | null>(null);
  const compare = validation.draft ? compareOf(validation.draft.body) : undefined;
  const key = `${dataVersion}|${paramKey}|${today ?? ""}|${JSON.stringify(draft.body.data)}|${JSON.stringify(compare ?? null)}`;

  // biome-ignore lint/correctness/useExhaustiveDependencies: params is a new object each render; `key` already carries its value.
  useEffect(() => {
    if (!validation.ok || !validation.draft) return;
    let live = true;
    const ir = validation.draft.body.data;
    const earlier = compare ? previousPeriod(ir, compare.field, compare.by, { params, today }) : null;
    // The previous period is a second ordinary query; if it fails, the number still shows, without the comparison.
    const prev: Promise<QueryResult | undefined> = earlier ? executor.run(earlier as IR, { manifest, params, today }).catch(() => undefined) : Promise.resolve(undefined);
    Promise.all([executor.run(ir, { manifest, params, today }), prev])
      .then(([result, previous]) => live && setState({ key, result, previous }))
      .catch((e: unknown) => live && setState({ key, error: e instanceof Error ? e.message : String(e) }));
    return () => void (live = false);
  }, [validation, key, executor, manifest, today]);

  const current = state?.key === key ? state : null;
  return { validation, columns: validation.columns, params, result: current?.result, previous: current?.previous, error: current?.error, loading: validation.ok && !current };
}
