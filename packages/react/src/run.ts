import { useEffect, useMemo, useState } from "react";
import type { Column, QueryResult } from "@crasi/bisque-ir";
import { validateDraft, type Draft, type DraftValidation, type Spec } from "@crasi/bisque-spec";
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
  const [state, setState] = useState<{ key: string; result?: QueryResult; error?: string } | null>(null);
  const key = `${dataVersion}|${paramKey}|${JSON.stringify(draft.body.data)}`;

  // biome-ignore lint/correctness/useExhaustiveDependencies: params is a new object each render; `key` already carries its value.
  useEffect(() => {
    if (!validation.ok || !validation.draft) return;
    let live = true;
    executor
      .run(validation.draft.body.data, { manifest, params, today })
      .then((result) => live && setState({ key, result }))
      .catch((e: unknown) => live && setState({ key, error: e instanceof Error ? e.message : String(e) }));
    return () => void (live = false);
  }, [validation, key, executor, manifest, today]);

  const current = state?.key === key ? state : null;
  return { validation, columns: validation.columns, params, result: current?.result, error: current?.error, loading: validation.ok && !current };
}
