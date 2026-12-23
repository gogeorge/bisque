import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { canExport, canWorkspace, channelLabel } from "@bisquejs/contract";
import type { Column, QueryResult, Row } from "@bisquejs/ir";
import {
  describeCodeDraft,
  describeDraft,
  evalArgs,
  isCodeDraft,
  isPatchDraft,
  validateCodeDraft,
  type AnyDraft,
  evalMetrics,
  GAP_TEXT,
  isBoard,
  localize,
  reportFromBoard,
  seriesRows,
  toneOf,
  validateDraft,
  type Artifact,
  type CodeDraft,
  type BoardSpec,
  type Draft,
  type Param,
  type Spec,
} from "@bisquejs/spec";
import { DEFAULT_RENDERERS, MetricCards, SeriesChart, type RendererMap, type RendererProps } from "./renderers";
import { missingContext, useDraftQuery, useMetricData, useSelectOptions, useViewRun, type Option, type QueryState } from "./run";
import { colLabel } from "./chart-kit";
import { download, fileName, toCsv } from "./export";
import { useBisque } from "./provider";
import { TurboView } from "./turbo-view";
import type { TurboStats } from "@bisquejs/turbo";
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
  options = {},
}: {
  spec: { params?: Record<string, Param> };
  values: Record<string, unknown>;
  onChange: (name: string, v: unknown) => void;
  /** Options of selects that read them from data, by param name. */
  options?: Record<string, Option[]>;
}) {
  const { locale, manifest } = useBisque();
  const controls = Object.entries(spec.params ?? {}).filter(([, p]) => !("bind" in p));
  if (!controls.length) return null;
  const tr = (x: Record<string, string>) => localize(x, locale, manifest.defaultLocale);
  return (
    <div className="bq-params">
      {controls.map(([name, p]) => {
        if ("bind" in p) return null;
        const label = tr(p.label);
        if (p.control === "slider")
          return (
            <label key={name}>
              {label} <input type="range" min={p.min} max={p.max} step={p.step ?? 1} value={Number(values[name])} onChange={(e) => onChange(name, Number(e.target.value))} />{" "}
              <b>{String(values[name])}</b>
            </label>
          );
        if (p.control === "number") return <NumberInput key={name} label={label} min={p.min} max={p.max} step={p.step} value={values[name]} onChange={(v) => onChange(name, v)} />;
        if (p.control === "select") {
          const opts: Option[] = p.options ? p.options.map((o) => ({ value: o.value, label: tr(o.label) })) : (options[name] ?? []);
          const cur = values[name];
          return (
            <label key={name}>
              {label}{" "}
              <select
                value={cur === null || cur === undefined ? "" : `v:${String(cur)}`}
                onChange={(e) => onChange(name, e.target.value === "" ? null : opts.find((o) => `v:${String(o.value)}` === e.target.value)?.value)}
              >
                {(p.optional || cur === null) && <option value="">{t(locale, "all")}</option>}
                {cur !== null && cur !== undefined && !opts.some((o) => String(o.value) === String(cur)) && <option value={`v:${String(cur)}`}>{String(cur)}</option>}
                {opts.map((o) => (
                  <option key={`v:${String(o.value)}`} value={`v:${String(o.value)}`}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          );
        }
        if (p.control === "date")
          return (
            <label key={name}>
              {label} <input type="date" value={typeof values[name] === "string" ? (values[name] as string) : ""} onChange={(e) => onChange(name, e.target.value || null)} />
            </label>
          );
        if (p.control === "dateRange") {
          const v = (values[name] ?? {}) as { from?: string | null; to?: string | null };
          return (
            <fieldset key={name} className="bq-range">
              <legend>{label}</legend>
              <input type="date" aria-label={`${label}: ${t(locale, "from")}`} value={v.from ?? ""} onChange={(e) => onChange(name, { ...v, from: e.target.value || null })} />
              <span aria-hidden="true">–</span>
              <input type="date" aria-label={`${label}: ${t(locale, "to")}`} value={v.to ?? ""} onChange={(e) => onChange(name, { ...v, to: e.target.value || null })} />
            </fieldset>
          );
        }
        if (p.control === "text") return <TextInput key={name} label={label} value={String(values[name] ?? "")} onChange={(v) => onChange(name, v)} />;
        if (p.control === "pick")
          return values[name] === null || values[name] === undefined ? (
            <span key={name} className="bq-muted bq-small">
              {label}: {t(locale, "clickToFilter")}
            </span>
          ) : (
            <span key={name} className="bq-chip" data-bisque-pick={name}>
              {label}: {String(values[name])}{" "}
              <button type="button" className="bq-link" aria-label={`${t(locale, "clear")} ${label}`} onClick={() => onChange(name, null)}>
                ×
              </button>
            </span>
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

/** Search text: applied a moment after typing stops, so each keystroke does not run the queries. */
function TextInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return (
    <label>
      {label}{" "}
      <input
        type="search"
        maxLength={100}
        value={text}
        aria-label={label}
        onChange={(e) => {
          const v = e.target.value;
          setText(v);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => onChange(v), 250);
        }}
      />
    </label>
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
  /** A spec, or code under Bisque Turbo. */
  draft: AnyDraft;
  /** null for a proposal preview: actions and navigation are off until Apply. */
  artifactId: string | null;
  context: Record<string, unknown>;
  renderers?: RendererMap;
  onQuery?: (q: QueryState) => void;
  onRenderError?: () => void;
  /** Code drafts: shape-only stats once the preview settles, for diagnostics. */
  onTurbo?: (stats: TurboStats) => void;
};

/** Draws a draft: a spec with the vetted renderers, or code in Bisque Turbo's sandbox. */
export function ArtifactBody(props: ArtifactBodyProps) {
  const { draft } = props;
  // A patch changes the host's own screen; it has nothing of its own to draw.
  if (isPatchDraft(draft)) return null;
  if (isCodeDraft(draft)) return <TurboView draft={draft} artifactId={props.artifactId} context={props.context} onSettled={props.onTurbo} />;
  return <SpecBody {...props} draft={draft} />;
}

/** Runs a draft's query (or a board's cards) and draws it with the vetted renderers. */
function SpecBody({ draft, artifactId, context, renderers, onQuery, onRenderError }: Omit<ArtifactBodyProps, "draft"> & { draft: Draft }) {
  const { manifest, locale } = useBisque();
  const [overrides, setOverrides] = useState<Record<string, unknown>>({});
  const q = useDraftQuery(draft, context, overrides);
  const options = useSelectOptions(draft.body, q.validation.ok);
  const setParam = (n: string, v: unknown) => setOverrides((o) => ({ ...o, [n]: v }));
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
  const controls = <ParamControls spec={body} values={q.params} options={options} onChange={setParam} />;
  const checked = q.validation.draft.body;
  if (isBoard(checked))
    return (
      <>
        {controls}
        <BoardBody
          board={checked}
          blocks={q.validation.blocks ?? []}
          params={q.params}
          draft={draft}
          artifactId={artifactId}
          renderers={renderers}
          onRenderError={onRenderError}
          onSetParam={setParam}
        />
      </>
    );
  if (q.error) return <p className="bq-error">{q.error}</p>;
  if (!q.result) return <p className="bq-muted bq-small">…</p>;
  return (
    <>
      {controls}
      <ViewBlock
        spec={checked}
        result={q.result}
        columns={q.columns}
        params={q.params}
        draft={draft}
        artifactId={artifactId}
        renderers={renderers}
        onRenderError={onRenderError}
        onSetParam={setParam}
      />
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
  /** Sets a param (a click with `onClick.set`). */
  onSetParam?: (name: string, value: unknown) => void;
};

/** One view's rows, drawn with its renderer; clicks, edits and actions only once applied. Clicks that filter work in previews too: they change nothing. */
function ViewBlock({ spec, result, columns, params, draft, artifactId, renderers, onRenderError, onSetParam }: ViewBlockProps) {
  const { manifest, locale, palette, today: pinned, navigate, runIntent, identity } = useBisque();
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
    params,
    today,
    onItemClick: !spec.onClick
      ? undefined
      : "set" in spec.onClick
        ? (row) => {
            const click = spec.onClick as { set: string; value: Parameters<typeof evalArgs>[0][string] };
            const v = evalArgs({ v: click.value }, scope(row)).v;
            // Clicking the value already picked clears it.
            onSetParam?.(click.set, params[click.set] !== null && String(params[click.set]) === String(v) ? null : v);
          }
        : live
          ? (row) => {
              const click = spec.onClick as { navigate: string; args: Parameters<typeof evalArgs>[0] };
              void navigate(click.navigate, evalArgs(click.args, scope(row)));
            }
          : undefined,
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
      {result.rows.length > 0 && canExport(manifest, identity().role, "csv") && (
        <button
          type="button"
          className="bq-link bq-small"
          data-bisque-export="csv"
          onClick={() => {
            const fields = spec.component === "table" ? spec.encode.columns.map((c) => c.field) : Object.keys(columns).filter((f) => result.rows.some((r) => f in r));
            const labelled = fields.map((f) => {
              const explicit = spec.component === "table" ? spec.encode.columns.find((c) => c.field === f)?.label : undefined;
              return { field: f, label: colLabel({ columns, locale, defaultLocale: manifest.defaultLocale }, f, explicit) };
            });
            download(toCsv(result.rows, labelled), fileName(title, "csv"));
          }}
        >
          {t(locale, "downloadCsv")}
        </button>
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
 * A board: cards laid out on the host's grid (by tab, when it has tabs),
 * calculator metrics computed from the inputs and the data (in order, so
 * later cards can use earlier ones), and the parts of the request it could
 * not include, worded by the host. Only the open tab's views run queries.
 */
function BoardBody({
  board,
  blocks,
  params,
  draft,
  artifactId,
  renderers,
  onRenderError,
  onSetParam,
}: {
  board: BoardSpec;
  blocks: { columns: Record<string, Column> }[];
  params: Record<string, unknown>;
  draft: Draft;
  artifactId: string | null;
  renderers?: RendererMap;
  onRenderError?: () => void;
  onSetParam?: (name: string, value: unknown) => void;
}) {
  const { manifest, locale, palette, today: pinned } = useBisque();
  const today = pinned ?? new Date().toISOString().slice(0, 10);
  const [tab, setTab] = useState(0);
  const data = useMetricData(board, params, true);
  const loc = (x: Record<string, string> | undefined) => localize(x, locale, manifest.defaultLocale);
  const scope: Record<string, number | null> = {};
  const cards: ReactNode[] = [];
  board.blocks.forEach((b, i) => {
    const spec = b.spec;
    const visible = (b.tab ?? 0) === tab;
    let content: ReactNode = null;
    // Metrics are computed on every tab, so later cards anywhere can use them.
    if (spec.component === "metrics") {
      const values = evalMetrics(spec, scope, params, today, data.values);
      for (const v of values) scope[v.id] = v.value;
      if (!visible) return;
      content = data.error ? (
        <p className="bq-error">{data.error}</p>
      ) : data.loading ? (
        <p className="bq-muted bq-small">…</p>
      ) : (
        <MetricCards spec={spec} values={values} locale={locale} defaultLocale={manifest.defaultLocale} />
      );
    } else if (!visible) return;
    else if (spec.component === "series") {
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
          onSetParam={onSetParam}
        />
      );
    }
    const title = loc(spec.title);
    cards.push(
      <section key={i} className={`bq-block bq-w-${b.width ?? "full"}`} data-bisque-block={i} data-component={spec.component}>
        {title && <h4 className="bq-block-title">{title}</h4>}
        <RenderBoundary onError={onRenderError}>{content}</RenderBoundary>
      </section>,
    );
  });
  const gaps = board.gaps ?? [];
  return (
    <>
      {board.tabs && (
        <div className="bq-tabs" role="tablist">
          {board.tabs.map((name, i) => (
            <button key={i} type="button" role="tab" aria-selected={tab === i} className={`bq-tab${tab === i ? " bq-tab-on" : ""}`} onClick={() => setTab(i)}>
              {loc(name)}
            </button>
          ))}
        </div>
      )}
      <div className="bq-board" role={board.tabs ? "tabpanel" : undefined}>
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
    </>
  );
}

/** A saved artifact on a host page: card, menu, footer text (Fig. 3). */
export function ArtifactView(props: { artifact: Artifact; context: Record<string, unknown>; renderers?: RendererMap }) {
  const { draft } = props.artifact;
  return isPatchDraft(draft) ? null : <ArtifactCard {...props} artifact={{ ...props.artifact, draft }} />;
}

function ArtifactCard({ artifact, context, renderers }: { artifact: Artifact & { draft: Draft | CodeDraft }; context: Record<string, unknown>; renderers?: RendererMap }) {
  const b = useBisque();
  const { manifest, locale } = b;
  const me = b.identity();
  const [menu, setMenu] = useState(false);
  const [explain, setExplain] = useState(false);
  const code = isCodeDraft(artifact.draft);
  const validation = useMemo(
    () => (isCodeDraft(artifact.draft) ? validateCodeDraft(artifact.draft, manifest, { role: me.role }) : validateDraft(artifact.draft, manifest, { role: me.role })),
    [artifact.draft, manifest, me.role],
  );
  const d = isCodeDraft(artifact.draft) ? describeCodeDraft(artifact.draft, manifest, { locale }) : describeDraft(artifact.draft, manifest, { locale, context });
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
  items.push([code ? (explain ? t(locale, "hideCode") : t(locale, "showCode")) : t(locale, "showQuery"), () => setExplain((x) => !x)]);
  if (!broken && !code && canExport(manifest, me.role, "print")) items.push([t(locale, "print"), () => window.print()]);
  // A weekly message of this page, on the host's first channel; it can be changed on the host's automations page.
  const channel = Object.keys(manifest.automations?.channels ?? {})[0];
  const specDraft = isCodeDraft(artifact.draft) ? null : artifact.draft;
  if (!broken && specDraft && b.canAutomate && channel)
    items.push([
      `${t(locale, "sendWeekly")} (${channelLabel(manifest, channel)})`,
      async () => {
        const { automation, skipped } = reportFromBoard(specDraft, manifest, { role: me.role, schedule: { every: "week", on: "mon" }, channel });
        const res = await b.applyAutomation(automation, {});
        if (res && !res.ok) return b.toast(res.message);
        const left = skipped.map((x) => x.title).join(", ");
        b.toast(`${t(locale, "sendWeeklyDone")}: ${d.title}${left ? `. ${t(locale, "notIncluded")}: ${left}` : ""}`);
      },
    ]);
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
          {code && <span className="bq-badge">{t(locale, "turboBadge")}</span>}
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
      {explain && code && isCodeDraft(artifact.draft) && (
        <div className="bq-card-foot">
          {d.lines.map((l, i) => (
            <p key={i} style={{ margin: "2px 0" }}>
              {l}
            </p>
          ))}
          <p style={{ margin: "2px 0" }}>
            {t(locale, "reads")}: {d.reads.join(", ")} · {t(locale, "changes")}: {d.changes.length ? d.changes.join("; ") : t(locale, "nothing")}
          </p>
          <pre className="bq-code">{artifact.draft.source}</pre>
        </div>
      )}
      {explain && !code && (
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
