import { useEffect, useMemo, useState } from "react";
import type { Column, QueryResult } from "@bisquejs/ir";
import { isBoard, runView, validateDraft, type Draft, type DraftValidation, type Param, type Spec } from "@bisquejs/spec";
import { useBisque } from "./provider";

type WithParams = { params?: Record<string, Param> };

/**
 * Param values for one render: binds follow host context, controls start at
 * their default unless the user moved them.
 */
export function paramValues(spec: WithParams, context: Record<string, unknown>, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, p] of Object.entries(spec.params ?? {})) {
    if ("bind" in p) out[name] = context[p.bind.slice("host.context.".length)] ?? null;
    else out[name] = name in overrides ? overrides[name] : p.default;
  }
  return out;
}

/** Context keys a spec needs from the page that the page has not provided. */
export function missingContext(spec: WithParams, context: Record<string, unknown>): string[] {
  return Object.values(spec.params ?? {})
    .filter((p): p is { bind: string } => "bind" in p)
    .map((p) => p.bind.slice("host.context.".length))
    .filter((k) => context[k] == null);
}

export type QueryState = {
  validation: DraftValidation;
  /** A single view's rows. Absent for a board, whose cards run their own queries. */
  result?: QueryResult;
  columns: Record<string, Column>;
  params: Record<string, unknown>;
  error?: string;
  loading: boolean;
};

/**
 * Runs one view (its query, merged queries and computed columns) through the
 * host's executor, once per change of data, params or spec. `enabled` is
 * false until the host validator has passed it.
 */
export function useViewRun(
  spec: Spec | null,
  columns: Record<string, Column>,
  params: Record<string, unknown>,
  enabled: boolean,
): { result?: QueryResult; error?: string; loading: boolean } {
  const { manifest, executor, today, dataVersion } = useBisque();
  const paramKey = JSON.stringify(params);
  const specKey = spec ? JSON.stringify([spec.data, spec.combine ?? null, spec.derive ?? null]) : "";
  const key = `${dataVersion}|${paramKey}|${specKey}`;
  const [state, setState] = useState<{ key: string; result?: QueryResult; error?: string } | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: params, spec and columns are new objects each render; `key` already carries their value.
  useEffect(() => {
    if (!enabled || !spec) return;
    let live = true;
    runView(spec, executor, { manifest, params, today, columns })
      .then((result) => live && setState({ key, result }))
      .catch((e: unknown) => live && setState({ key, error: e instanceof Error ? e.message : String(e) }));
    return () => void (live = false);
  }, [enabled, key, executor, manifest, today]);

  const current = state?.key === key ? state : null;
  return { result: current?.result, error: current?.error, loading: enabled && !!spec && !current };
}

/**
 * Host validation, then the query, for one draft. Validation runs on every
 * render of a saved artifact as well as on proposals: the host validator is
 * the authority (P2), and a contract change can break an artifact that was
 * fine yesterday. A board's cards run their own queries as they render.
 */
export function useDraftQuery(draft: Draft, context: Record<string, unknown>, overrides: Record<string, unknown> = {}): QueryState {
  const { manifest, identity } = useBisque();
  const role = identity().role;
  const validation = useMemo(() => validateDraft(draft, manifest, { role }), [draft, manifest, role]);
  const params = paramValues(draft.body, context, overrides);
  const body = validation.draft?.body;
  const view = body && !isBoard(body) ? body : null;
  const run = useViewRun(view, validation.columns, params, validation.ok && !!view);
  if (body && isBoard(body)) return { validation, columns: {}, params, loading: false };
  return { validation, columns: validation.columns, params, result: run.result, error: run.error, loading: run.loading };
}
