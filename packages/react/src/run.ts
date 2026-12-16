import { useEffect, useMemo, useState } from "react";
import { addDaysIso, type Column, type QueryResult } from "@bisquejs/ir";
import { isBoard, runMetricFrom, runView, validateDraft, type BoardSpec, type Draft, type DraftValidation, type Param, type Spec } from "@bisquejs/spec";
import { useBisque } from "./provider";

type WithParams = { params?: Record<string, Param> };

const todayIso = () => new Date().toISOString().slice(0, 10);
const dateOf = (v: unknown, today: string): string | null =>
  v && typeof v === "object" && "today" in v ? addDaysIso(today, (v as { today: number }).today) : typeof v === "string" ? v : null;

/**
 * Param values for one render: binds follow host context, controls start at
 * their default unless the user moved them. Dates written relative to today
 * become dates; a pick starts empty, a text input starts with its default.
 */
export function paramValues(spec: WithParams, context: Record<string, unknown>, overrides: Record<string, unknown> = {}, today = todayIso()): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, p] of Object.entries(spec.params ?? {})) {
    if ("bind" in p) out[name] = context[p.bind.slice("host.context.".length)] ?? null;
    else if (name in overrides) out[name] = overrides[name];
    else if (p.control === "date") out[name] = dateOf(p.default, today);
    else if (p.control === "dateRange") out[name] = { from: dateOf(p.default.from, today), to: dateOf(p.default.to, today) };
    else if (p.control === "text") out[name] = p.default ?? "";
    else if (p.control === "pick") out[name] = null;
    else out[name] = p.default;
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
 * Runs one view (its query, merged queries, computed columns and steps)
 * through the host's executor, once per change of data, params or spec.
 * `enabled` is false until the host validator has passed it.
 */
export function useViewRun(
  spec: Spec | null,
  columns: Record<string, Column>,
  params: Record<string, unknown>,
  enabled: boolean,
): { result?: QueryResult; error?: string; loading: boolean } {
  const { manifest, executor, today, dataVersion, locale } = useBisque();
  const paramKey = JSON.stringify(params);
  const specKey = spec ? JSON.stringify([spec.data, spec.combine ?? null, spec.derive ?? null, spec.steps ?? null]) : "";
  const key = `${dataVersion}|${paramKey}|${specKey}|${locale}`;
  const [state, setState] = useState<{ key: string; result?: QueryResult; error?: string } | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: params, spec and columns are new objects each render; `key` already carries their value.
  useEffect(() => {
    if (!enabled || !spec) return;
    let live = true;
    runView(spec, executor, { manifest, params, today, columns, locale })
      .then((result) => live && setState({ key, result }))
      .catch((e: unknown) => live && setState({ key, error: e instanceof Error ? e.message : String(e) }));
    return () => void (live = false);
  }, [enabled, key, executor, manifest, today]);

  const current = state?.key === key ? state : null;
  return { result: current?.result, error: current?.error, loading: enabled && !!spec && !current };
}

export type Option = { value: unknown; label: string };

/**
 * Options of selects that read them from data (`from`): the distinct values
 * of one column, in the query's order. They run in the browser through the
 * host's executor like any view, and only after validation passed.
 */
export function useSelectOptions(spec: WithParams, enabled: boolean): Record<string, Option[]> {
  const { manifest, executor, today, dataVersion } = useBisque();
  const sources = Object.entries(spec.params ?? {}).flatMap(([name, p]) => (!("bind" in p) && p.control === "select" && p.from ? [[name, p.from] as const] : []));
  const key = `${dataVersion}|${JSON.stringify(sources)}`;
  const [state, setState] = useState<{ key: string; options: Record<string, Option[]> } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` carries the sources and the data version.
  useEffect(() => {
    if (!enabled || !sources.length) return;
    let live = true;
    Promise.all(
      sources.map(async ([name, from]) => {
        const res = await executor.run(from.data, { manifest, today });
        const seen = new Set<string>();
        const opts: Option[] = [];
        for (const r of res.rows) {
          const v = r[from.value];
          if (v == null || seen.has(String(v))) continue;
          seen.add(String(v));
          opts.push({ value: v, label: String(from.label ? (r[from.label] ?? v) : v) });
        }
        return [name, opts] as const;
      }),
    )
      .then((pairs) => live && setState({ key, options: Object.fromEntries(pairs) }))
      .catch(() => live && setState({ key, options: {} }));
    return () => void (live = false);
  }, [enabled, key, executor, manifest, today]);
  return state?.key === key ? state.options : {};
}

/**
 * Values of calculator metrics that read the host's data (`from`), by
 * metric id: each query runs through the executor and is reduced to one
 * number, in the browser.
 */
export function useMetricData(
  board: BoardSpec | null,
  params: Record<string, unknown>,
  enabled: boolean,
): { values: Record<string, number | null>; loading: boolean; error?: string } {
  const { manifest, executor, today, dataVersion, locale } = useBisque();
  const items = (board?.blocks ?? []).flatMap((b) => (b.spec.component === "metrics" ? b.spec.items.filter((it) => it.from) : []));
  const key = `${dataVersion}|${JSON.stringify(params)}|${JSON.stringify(items.map((it) => [it.id, it.from]))}|${locale}`;
  const [state, setState] = useState<{ key: string; values: Record<string, number | null>; error?: string } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` carries the items, params and data version.
  useEffect(() => {
    if (!enabled || !items.length) return;
    let live = true;
    Promise.all(items.map(async (it) => [it.id, await runMetricFrom(it.from!, executor, { manifest, params, today, locale })] as const))
      .then((pairs) => live && setState({ key, values: Object.fromEntries(pairs) }))
      .catch((e: unknown) => live && setState({ key, values: {}, error: e instanceof Error ? e.message : String(e) }));
    return () => void (live = false);
  }, [enabled, key, executor, manifest, today]);
  if (!items.length) return { values: {}, loading: false };
  const current = state?.key === key ? state : null;
  return { values: current?.values ?? {}, loading: enabled && !current, error: current?.error };
}

/**
 * Host validation, then the query, for one draft. Validation runs on every
 * render of a saved artifact as well as on proposals: the host validator is
 * the authority (P2), and a contract change can break an artifact that was
 * fine yesterday. A board's cards run their own queries as they render.
 */
export function useDraftQuery(draft: Draft, context: Record<string, unknown>, overrides: Record<string, unknown> = {}): QueryState {
  const { manifest, identity, today } = useBisque();
  const role = identity().role;
  const validation = useMemo(() => validateDraft(draft, manifest, { role }), [draft, manifest, role]);
  const params = paramValues(draft.body, context, overrides, today ?? undefined);
  const body = validation.draft?.body;
  const view = body && !isBoard(body) ? body : null;
  const run = useViewRun(view, validation.columns, params, validation.ok && !!view);
  if (body && isBoard(body)) return { validation, columns: {}, params, loading: false };
  return { validation, columns: validation.columns, params, result: run.result, error: run.error, loading: run.loading };
}
