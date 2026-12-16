import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { canWorkspace } from "@bisquejs/contract";
import type { Column, QueryResult, Row } from "@bisquejs/ir";
import {
  describeDraft,
  evalArgs,
  evalMetrics,
  GAP_TEXT,
  isBoard,
  localize,
  seriesRows,
  toneOf,
  validateDraft,
  type Artifact,
  type BoardSpec,
  type Draft,
  type Param,
  type Spec,
} from "@bisquejs/spec";
import { DEFAULT_RENDERERS, MetricCards, SeriesChart, type RendererMap, type RendererProps } from "./renderers";
import { missingContext, useDraftQuery, useViewRun, type QueryState } from "./run";
import { useBisque } from "./provider";
import { t } from "./i18n";

class RenderBoundary extends Component<{ children: ReactNode; onError?: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onError?.();
  }
  render() {
    return this.state.failed ? <p className="bq-error">This view could not be drawn.</p> : this.props.children;
  }
}

export function ParamControls({
  spec,
  values,
  onChange,
}: {
  spec: { params?: Record<string, Param> };
  values: Record<string, unknown>;
  onChange: (name: string, v: unknown) => void;
}) {
  const { locale, manifest } = useBisque();
  const controls = Object.entries(spec.params ?? {}).filter(([, p]) => !("bind" in p));
  if (!controls.length) return null;
  return (
    <div className="bq-params">
      {controls.map(([name, p]) => {
        if ("bind" in p) return null;
        const label = localize(p.label, locale, manifest.defaultLocale);
        if (p.control === "slider")
          return (
            <label key={name}>
              {label} <input type="range" min={p.min} max={p.max} step={p.step ?? 1} value={Number(values[name])} onChange={(e) => onChange(name, Number(e.target.value))} />{" "}
              <b>{String(values[name])}</b>
            </label>
          );
        if (p.control === "number") return <NumberInput key={name} label={label} min={p.min} max={p.max} step={p.step} value={values[name]} onChange={(v) => onChange(name, v)} />;
        if (p.control === "select")
          return (
            <label key={name}>
              {label}{" "}
              <select value={String(values[name])} onChange={(e) => onChange(name, p.options.find((o) => String(o.value) === e.target.value)?.value)}>
                {p.options.map((o) => (
                  <option key={String(o.value)} value={String(o.value)}>
                    {localize(o.label, locale, manifest.defaultLocale)}
                  </option>
                ))}
              </select>
            </label>
          );
        return (
          <label key={name}>
            <input type="checkbox" checked={!!values[name]} onChange={(e) => onChange(name, e.target.checked)} /> {label}
          </label>
        );
      })}
    </div>
  );
}

/**
 * A typed what-if number. The value stays in this tab: it feeds formulas
 * and query params, and is never saved or sent anywhere. Out-of-range or
 * unparsable text keeps the last good value.
 */
function NumberInput({ label, min, max, step, value, onChange }: { label: string; min?: number; max?: number; step?: number; value: unknown; onChange: (v: number) => void }) {
  const [text, setText] = useState(String(value ?? ""));
  return (
    <label>
      {label}{" "}
      <input
        type="number"
        inputMode="decimal"
        min={min}
        max={max}
        step={step ?? "any"}
        value={text}
        aria-label={label}
        onChange={(e) => {
          setText(e.target.value);
          const n = Number(e.target.value);
          if (e.target.value.trim() === "" || !Number.isFinite(n)) return;
          if ((min !== undefined && n < min) || (max !== undefined && n > max)) return;
          onChange(n);
        }}
      />
    </label>
  );
}

export type ArtifactBodyProps = {
  draft: Draft;
  /** null for a proposal preview: actions and navigation are off until Apply. */
  artifactId: string | null;
  context: Record<string, unknown>;
  renderers?: RendererMap;
  onQuery?: (q: QueryState) => void;
  onRenderError?: () => void;
};

/** Runs a draft's query (or a board's cards) and draws it with the vetted renderers. */
export function ArtifactBody({ draft, artifactId, context, renderers, onQuery, onRenderError }: ArtifactBodyProps) {
  const { manifest, locale } = useBisque();
  const [overrides, setOverrides] = useState<Record<string, unknown>>({});
  const q = useDraftQuery(draft, context, overrides);
  const onQueryRef = useRef(onQuery);
  onQueryRef.current = onQuery;
  // biome-ignore lint/correctness/useExhaustiveDependencies: q is a new object each render; these are the parts that mean it changed.
  useEffect(() => {
    if (!q.loading) onQueryRef.current?.(q);
  }, [q.loading, q.result, q.validation]);

  const body = draft.body;
  const missing = missingContext(body, context);
  if (missing.length)
    return (
      <p className="bq-muted bq-small">
        {t(locale, "waiting")}: {missing.map((k) => manifest.context[k]?.label ?? k).join(", ")}
      </p>
    );
  if (!q.validation.ok || !q.validation.draft) return null;
  const controls = <ParamControls spec={body} values={q.params} onChange={(n, v) => setOverrides((o) => ({ ...o, [n]: v }))} />;
  const checked = q.validation.draft.body;
  if (isBoard(checked))
    return (
      <>
        {controls}
        <BoardBody board={checked} blocks={q.validation.blocks ?? []} params={q.params} draft={draft} artifactId={artifactId} renderers={renderers} onRenderError={onRenderError} />
      </>
    );
  if (q.error) return <p className="bq-error">{q.error}</p>;
  if (!q.result) return <p className="bq-muted bq-small">…</p>;
  return (
    <>
      {controls}
      <ViewBlock spec={checked} result={q.result} columns={q.columns} params={q.params} draft={draft} artifactId={artifactId} renderers={renderers} onRenderError={onRenderError} />
    </>
  );
}

type ViewBlockProps = {
  spec: Spec;
  result: QueryResult;
  columns: Record<string, Column>;
  params: Record<string, unknown>;
  draft: Draft;
  artifactId: string | null;
  renderers?: RendererMap;
  onRenderError?: () => void;
};

/** One view's rows, drawn with its renderer; clicks, edits and actions only once applied. */
function ViewBlock({ spec, result, columns, params, draft, artifactId, renderers, onRenderError }: ViewBlockProps) {
  const { manifest, locale, palette, today: pinned, navigate, runIntent } = useBisque();
  const today = pinned ?? new Date().toISOString().slice(0, 10);
  const live = artifactId !== null;
  const title = localize(spec.title, locale, manifest.defaultLocale);
  const scope = (row?: Row, inputs?: Record<string, unknown>) => ({ row, inputs, params, today });
  const props: RendererProps = {
    spec,
    rows: result.rows,
    columns,
    locale,
    defaultLocale: manifest.defaultLocale,
    palette,
    toneOf: spec.highlight?.length ? (row) => toneOf(row, spec.highlight, params, today) : undefined,
    onItemClick: live && spec.onClick ? (row) => void navigate(spec.onClick!.navigate, evalArgs(spec.onClick!.args, scope(row))) : undefined,
    onEdit:
      live && spec.component === "grid"
        ? async (row, column, value) => {
            const col = spec.encode.columns.find((c) => c.field === column);
            if (!col?.edit) return false;
            const call = { ...evalArgs(col.edit.args, scope(row)), [col.edit.value]: value };
            const out = await runIntent({ artifactId, acts: draft.manifest.acts, intent: col.edit.intent, calls: [call], artifactTitle: title });
            return out.ok;
          }
        : undefined,
    onAction:
      live && spec.component === "actionTable"
        ? async (selected) => {
            const a = spec.encode.action;
            await runIntent({
              artifactId,
              acts: draft.manifest.acts,
              intent: a.intent,
              calls: selected.map((s) => evalArgs(a.args, scope(s.row, s.inputs))),
              artifactTitle: title,
            });
          }
        : undefined,
  };
  const R = { ...DEFAULT_RENDERERS, ...renderers }[spec.component] as (p: RendererProps) => ReactNode;
  return (
    <>
      {result.rows.length === 0 ? (
        <p className="bq-muted bq-small">{t(locale, "empty")}</p>
      ) : (
        <RenderBoundary key={spec.component} onError={onRenderError}>
          <R {...props} />
        </RenderBoundary>
      )}
      {result.truncated && (
        <p className="bq-muted bq-small">
          Showing the first {result.rows.length} of {result.total} rows.
        </p>
      )}
    </>
  );
}

/** A board card that runs a query: its own run, with the board's params. */
function BoardView(props: Omit<ViewBlockProps, "result">) {
  const run = useViewRun(props.spec, props.columns, props.params, true);
  if (run.error) return <p className="bq-error">{run.error}</p>;
  if (!run.result) return <p className="bq-muted bq-small">…</p>;
  return <ViewBlock {...props} result={run.result} />;
}

/**
 * A board: cards laid out on the host's grid, calculator metrics computed
 * from the inputs (in order, so later cards can use earlier ones), and the
 * parts of the request it could not include, worded by the host.
 */
function BoardBody({
  board,
  blocks,
  params,
  draft,
  artifactId,
  renderers,
  onRenderError,
}: {
  board: BoardSpec;
  blocks: { columns: Record<string, Column> }[];
  params: Record<string, unknown>;
  draft: Draft;
  artifactId: string | null;
  renderers?: RendererMap;
  onRenderError?: () => void;
}) {
  const { manifest, locale, palette, today: pinned } = useBisque();
  const today = pinned ?? new Date().toISOString().slice(0, 10);
  const loc = (x: Record<string, string> | undefined) => localize(x, locale, manifest.defaultLocale);
  const scope: Record<string, number | null> = {};
  const cards = board.blocks.map((b, i) => {
    const spec = b.spec;
    let content: ReactNode;
    if (spec.component === "metrics") {
      const values = evalMetrics(spec, scope, params, today);
      for (const v of values) scope[v.id] = v.value;
      content = <MetricCards spec={spec} values={values} locale={locale} defaultLocale={manifest.defaultLocale} />;
    } else if (spec.component === "series") {
      const { rows, mark } = seriesRows(spec, { ...scope }, params, today);
      content = rows.length ? (
        <SeriesChart spec={spec} rows={rows} mark={mark} locale={locale} defaultLocale={manifest.defaultLocale} palette={palette} />
      ) : (
        <p className="bq-muted bq-small">{t(locale, "empty")}</p>
      );
    } else {
      content = (
        <BoardView
          spec={{ ...spec, params: board.params } as Spec}
          columns={blocks[i]?.columns ?? {}}
          params={params}
          draft={draft}
          artifactId={artifactId}
          renderers={renderers}
          onRenderError={onRenderError}
        />
      );
    }
    const title = loc(spec.title);
    return (
      <section key={i} className={`bq-block bq-w-${b.width ?? "full"}`} data-bisque-block={i} data-component={spec.component}>
        {title && <h4 className="bq-block-title">{title}</h4>}
        <RenderBoundary onError={onRenderError}>{content}</RenderBoundary>
      </section>
    );
  });
  const gaps = board.gaps ?? [];
  return (
    <div className="bq-board">
      {cards}
      {gaps.length > 0 && (
        <aside className="bq-gaps" data-bisque-gaps={gaps.length}>
          <b>{t(locale, "notIncluded")}</b>
          <ul>
            {gaps.map((g, i) => (
              <li key={i}>
                {loc(g.what)}: {GAP_TEXT[g.reason]}.
              </li>
            ))}
          </ul>
        </aside>
      )}
    </div>
  );
}

/** A saved artifact on a host page: card, menu, footer text (Fig. 3). */
export function ArtifactView({ artifact, context, renderers }: { artifact: Artifact; context: Record<string, unknown>; renderers?: RendererMap }) {
  const b = useBisque();
  const { manifest, locale } = b;
  const me = b.identity();
  const [menu, setMenu] = useState(false);
  const [explain, setExplain] = useState(false);
  const validation = useMemo(() => validateDraft(artifact.draft, manifest, { role: me.role }), [artifact.draft, manifest, me.role]);
  const d = describeDraft(artifact.draft, manifest, { locale, context });
  const mine = artifact.owner === me.user;
  const broken = !validation.ok;

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(false);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [menu]);

  const items: [string, () => void][] = [];
  if (b.conductor && mine) items.push([t(locale, "edit"), () => b.openComposer({ slot: artifact.draft.placement.slot, context, artifact })]);
  items.push([t(locale, "showQuery"), () => setExplain((x) => !x)]);
  if (mine && canWorkspace(manifest, me.role))
    items.push(
      artifact.visibility === "private"
        ? [t(locale, "shareTeam"), () => void b.setVisibility(artifact, "workspace")]
        : [t(locale, "makePrivate"), () => void b.setVisibility(artifact, "private")],
    );
  if (mine && artifact.rev > 1) items.push([t(locale, "undo"), () => void b.revert(artifact)]);
  if (!mine) items.push([t(locale, "hideForMe"), () => void b.hide(artifact)]);
  if (mine)
    items.push([
      t(locale, "remove"),
      async () => {
        await b.remove(artifact);
        b.toast(`${t(locale, "remove")}: ${d.title}`, async () => {
          const cur = await b.store.get(artifact.id);
          if (cur) await b.store.saveRevision({ ...cur, status: "live" }, cur.rev);
          b.refresh();
        });
      },
    ]);

  return (
    <section className={`bq-card${broken ? " bq-warn" : ""}`} data-bisque-artifact={artifact.id}>
      <div className="bq-card-head">
        <h3 className="bq-card-title" title={d.title}>
          {d.title}
        </h3>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          {artifact.visibility === "workspace" && <span className="bq-badge">{mine ? t(locale, "workspace") : `${t(locale, "by")} ${artifact.ownerName ?? artifact.owner}`}</span>}
          {broken && <span className="bq-badge">{t(locale, "needsAttention")}</span>}
          <div className="bq-menu">
            <button
              type="button"
              className="bq-link"
              aria-label="Artifact menu"
              aria-expanded={menu}
              onClick={(e) => {
                e.stopPropagation();
                setMenu((m) => !m);
              }}
            >
              ⋯
            </button>
            {menu && (
              <div className="bq-menu-list" role="menu">
                {items.map(([label, f]) => (
                  <button
                    type="button"
                    key={label}
                    role="menuitem"
                    onClick={() => {
                      setMenu(false);
                      f();
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
      {broken ? (
        <div className="bq-small">
          <p>The app changed since this was made, so it no longer passes the app's checks:</p>
          <ul>
            {validation.problems.slice(0, 4).map((p, i) => (
              <li key={i}>{p.message}</li>
            ))}
          </ul>
          {b.conductor && mine && (
            <button
              type="button"
              className="bq-btn"
              onClick={() => b.openComposer({ slot: artifact.draft.placement.slot, context, artifact, prompt: "Fix this so it works with the app again." })}
            >
              {t(locale, "edit")}
            </button>
          )}
        </div>
      ) : (
        <ArtifactBody draft={artifact.draft} artifactId={artifact.id} context={context} renderers={renderers} />
      )}
      {explain && (
        <div className="bq-card-foot">
          {d.lines.map((l, i) => (
            <p key={i} style={{ margin: "2px 0" }}>
              {l}
            </p>
          ))}
          <p style={{ margin: "2px 0" }}>
            {t(locale, "reads")}: {d.reads.join(", ")} · {t(locale, "changes")}: {d.changes.length ? d.changes.join("; ") : t(locale, "nothing")}
          </p>
          <p style={{ margin: "2px 0" }}>{t(locale, "runs")}</p>
        </div>
      )}
    </section>
  );
}
