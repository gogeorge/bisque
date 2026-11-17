import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { canWorkspace } from "@bisque/contract";
import type { Row } from "@bisque/ir";
import { automationFromView, describeDraft, evalArgs, localize, validateDraft, type Artifact, type ArtifactRevision, type Draft, type Spec } from "@bisque/spec";
import { csvColumns, download, fileName, svgFile, toCsv } from "./export";
import { DEFAULT_RENDERERS, type RendererMap, type RendererProps } from "./renderers";
import { missingContext, useDraftQuery, type QueryState } from "./run";
import { useBisque } from "./provider";
import { t } from "./i18n";
import { PublishTemplate } from "./templates";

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

export function ParamControls({ spec, values, onChange }: { spec: Spec; values: Record<string, unknown>; onChange: (name: string, v: unknown) => void }) {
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

export type ArtifactBodyProps = {
  draft: Draft;
  /** null for a proposal preview: actions and navigation are off until Apply. */
  artifactId: string | null;
  context: Record<string, unknown>;
  renderers?: RendererMap;
  onQuery?: (q: QueryState) => void;
  onRenderError?: () => void;
};

/** Runs a draft's query and draws it with the vetted renderer for its component. */
export function ArtifactBody({ draft, artifactId, context, renderers, onQuery, onRenderError }: ArtifactBodyProps) {
  const { manifest, locale, palette, today, navigate, runIntent } = useBisque();
  const [overrides, setOverrides] = useState<Record<string, unknown>>({});
  const q = useDraftQuery(draft, context, overrides);
  const onQueryRef = useRef(onQuery);
  onQueryRef.current = onQuery;
  // biome-ignore lint/correctness/useExhaustiveDependencies: q is a new object each render; these are the parts that mean it changed.
  useEffect(() => {
    if (!q.loading) onQueryRef.current?.(q);
  }, [q.loading, q.result, q.validation]);

  const spec = draft.body;
  const missing = missingContext(spec, context);
  if (missing.length)
    return (
      <p className="bq-muted bq-small">
        {t(locale, "waiting")}: {missing.map((k) => manifest.context[k]?.label ?? k).join(", ")}
      </p>
    );
  if (!q.validation.ok) return null;
  if (q.error) return <p className="bq-error">{q.error}</p>;
  if (!q.result) return <p className="bq-muted bq-small">…</p>;

  const live = artifactId !== null;
  const title = localize(spec.title, locale, manifest.defaultLocale);
  const scope = (row?: Row, inputs?: Record<string, unknown>) => ({ row, inputs, params: q.params, today });
  const props: RendererProps = {
    spec,
    rows: q.result.rows,
    previous: q.previous?.rows,
    columns: q.columns,
    locale,
    defaultLocale: manifest.defaultLocale,
    palette,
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
      live && spec.component === "form"
        ? async ([s]) => {
            const f = spec.encode;
            const out = await runIntent({ artifactId, acts: draft.manifest.acts, intent: f.intent, calls: [evalArgs(f.args, scope(undefined, s.inputs))], artifactTitle: title });
            return out.ok;
          }
        : live && spec.component === "actionTable"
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
      {spec.caption && <p className="bq-caption">{localize(spec.caption, locale, manifest.defaultLocale)}</p>}
      <ParamControls spec={spec} values={q.params} onChange={(n, v) => setOverrides((o) => ({ ...o, [n]: v }))} />
      {q.result.rows.length === 0 && spec.component !== "form" ? (
        <p className="bq-muted bq-small">{t(locale, "empty")}</p>
      ) : (
        <RenderBoundary key={spec.component} onError={onRenderError}>
          <R {...props} />
        </RenderBoundary>
      )}
      {q.result.truncated && (
        <p className="bq-muted bq-small">
          Showing the first {q.result.rows.length} of {q.result.total} rows.
        </p>
      )}
    </>
  );
}

/** A saved artifact on a host page: card, menu, footer text (Fig. 3). */
/** How the user arranged this view in its slot, and how to change that. Present inside a BisqueSlot. */
export type Arrangement = {
  pinned: boolean;
  narrow: boolean;
  collapsed: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  move: (d: -1 | 1) => void;
  toggle: (k: "narrow" | "collapsed" | "pinned") => void;
};

export function ArtifactView({
  artifact,
  context,
  renderers,
  arrangement: ar,
}: {
  artifact: Artifact;
  context: Record<string, unknown>;
  renderers?: RendererMap;
  arrangement?: Arrangement;
}) {
  const b = useBisque();
  const { manifest, locale } = b;
  const me = b.identity();
  const [menu, setMenu] = useState(false);
  const [explain, setExplain] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [revisions, setRevisions] = useState<ArtifactRevision[] | null>(null);
  const [subscribing, setSubscribing] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const shown = useRef<QueryState | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const openHistory = async () => setRevisions((await b.store.history(artifact.id)).slice().reverse());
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
  // Revising picks up the conversation that made the view: listing may have left it out.
  const revise = async (prompt?: string) =>
    b.openComposer({ slot: artifact.draft.placement.slot, context, artifact: (await b.store.get(artifact.id).catch(() => undefined)) ?? artifact, ...(prompt ? { prompt } : {}) });
  if (b.conductor && mine) items.push([t(locale, "edit"), () => void revise()]);
  if (mine) items.push([t(locale, "rename"), () => setRenaming(d.title)]);
  // Anyone who can see a view may copy it for themselves; the copy is checked against their own role.
  if (!broken) items.push([t(locale, "duplicate"), () => void b.duplicate(artifact)]);
  items.push([t(locale, "showQuery"), () => setExplain((x) => !x)]);
  if (mine) items.push([t(locale, "history"), () => void openHistory()]);
  const channels = Object.keys(manifest.automations?.channels ?? {});
  if (!broken && b.canAutomate && channels.length) items.push([t(locale, "subscribe"), () => setSubscribing(true)]);
  // Downloads come from what this card shows, in this browser: rows the user already has.
  if (!broken)
    items.push([
      t(locale, "downloadCsv"),
      () => {
        const q = shown.current;
        if (!q?.result) return;
        download(fileName(d.title, "csv"), "text/csv;charset=utf-8", `\ufeff${toCsv(q.result.rows, csvColumns(q.result.rows, q.columns))}`);
      },
    ]);
  if (
    !broken &&
    artifact.draft.body.component !== "table" &&
    artifact.draft.body.component !== "grid" &&
    artifact.draft.body.component !== "actionTable" &&
    artifact.draft.body.component !== "heatmap"
  )
    items.push([
      t(locale, "downloadImage"),
      () => {
        const svg = bodyRef.current?.querySelector<SVGSVGElement>("svg.bq-chart");
        if (svg) download(fileName(d.title, "svg"), "image/svg+xml", svgFile(svg));
      },
    ]);
  if (ar) {
    items.push([t(locale, ar.pinned ? "unpin" : "pin"), () => ar.toggle("pinned")]);
    if (ar.canMoveUp) items.push([t(locale, "moveUp"), () => ar.move(-1)]);
    if (ar.canMoveDown) items.push([t(locale, "moveDown"), () => ar.move(1)]);
    items.push([t(locale, ar.narrow ? "makeWide" : "makeNarrow"), () => ar.toggle("narrow")]);
  }
  if (mine && canWorkspace(manifest, me.role))
    items.push(
      artifact.visibility === "private"
        ? [t(locale, "shareTeam"), () => void b.setVisibility(artifact, "workspace")]
        : [t(locale, "makePrivate"), () => void b.setVisibility(artifact, "private")],
    );
  if (mine && !broken && b.templates) items.push([t(locale, "publishTemplate"), () => setPublishing(true)]);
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
    <section
      className={`bq-card${broken ? " bq-warn" : ""}${ar?.narrow ? " bq-narrow" : ""}${ar?.collapsed ? " bq-collapsed" : ""}${ar?.pinned ? " bq-pinned" : ""}`}
      data-bisque-artifact={artifact.id}
    >
      <div className="bq-card-head">
        {renaming === null ? (
          <h3 className="bq-card-title" title={d.title}>
            {d.title}
          </h3>
        ) : (
          <form
            className="bq-rename"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await b.rename(artifact, renaming)) setRenaming(null);
            }}
          >
            <input
              value={renaming}
              maxLength={80}
              aria-label={t(locale, "rename")}
              // biome-ignore lint/a11y/noAutofocus: the user just chose Rename; the field is what they act on next.
              autoFocus
              onChange={(e) => setRenaming(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                e.stopPropagation();
                setRenaming(null);
              }}
            />
            <button type="submit" className="bq-btn" disabled={!renaming.trim()}>
              {t(locale, "save")}
            </button>
            <button type="button" className="bq-link" onClick={() => setRenaming(null)}>
              {t(locale, "cancel")}
            </button>
          </form>
        )}
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          {artifact.visibility === "workspace" && <span className="bq-badge">{mine ? t(locale, "workspace") : `${t(locale, "by")} ${artifact.ownerName ?? artifact.owner}`}</span>}
          {broken && <span className="bq-badge">{t(locale, "needsAttention")}</span>}
          {ar?.pinned && (
            <span className="bq-badge" title={t(locale, "pinned")}>
              📌
            </span>
          )}
          {ar && (
            <button
              type="button"
              className="bq-link"
              aria-expanded={!ar.collapsed}
              aria-label={t(locale, ar.collapsed ? "expand" : "collapse")}
              title={t(locale, ar.collapsed ? "expand" : "collapse")}
              onClick={() => ar.toggle("collapsed")}
            >
              {ar.collapsed ? "▸" : "▾"}
            </button>
          )}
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
            <button type="button" className="bq-btn" onClick={() => void revise("Fix this so it works with the app again.")}>
              {t(locale, "edit")}
            </button>
          )}
        </div>
      ) : ar?.collapsed ? null : (
        <div ref={bodyRef}>
          <ArtifactBody draft={artifact.draft} artifactId={artifact.id} context={context} renderers={renderers} onQuery={(q) => void (shown.current = q)} />
        </div>
      )}
      {subscribing && <SubscribeForm artifact={artifact} channels={channels} onDone={() => setSubscribing(false)} />}
      {publishing && <PublishTemplate artifact={artifact} onDone={() => setPublishing(false)} />}
      {revisions && (
        <section className="bq-history" aria-label={t(locale, "history")}>
          <div className="bq-history-head">
            <b>{t(locale, "history").replace("…", "")}</b>
            <button type="button" className="bq-link" onClick={() => setRevisions(null)} aria-label={t(locale, "close")}>
              ×
            </button>
          </div>
          <ol>
            {revisions.map((r) => (
              <li key={r.rev}>
                <span>
                  {t(locale, "version")} {r.rev}
                  {r.rev === artifact.rev ? ` (${t(locale, "current")})` : ""} · {localize(r.draft.body.title, locale, manifest.defaultLocale)}
                </span>
                <span className="bq-muted bq-small">
                  {r.updatedAt ? new Date(r.updatedAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }) : ""} · {r.updatedBy}
                </span>
                {r.rev < artifact.rev && (
                  <button
                    type="button"
                    className="bq-btn bq-small-btn"
                    onClick={async () => {
                      if (await b.restore(artifact, r.rev)) setRevisions(null);
                    }}
                  >
                    {t(locale, "restore")}
                  </button>
                )}
              </li>
            ))}
          </ol>
        </section>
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

const SCHEDULES = {
  daily: { every: "day" },
  weekly: { every: "week", on: "mon" },
  monthly: { every: "month", day: 1 },
} as const;

/** "Send me this view every Monday": the view's own query as a digest automation, saved by the host. */
function SubscribeForm({ artifact, channels, onDone }: { artifact: Artifact; channels: string[]; onDone: () => void }) {
  const b = useBisque();
  const { manifest, locale } = b;
  const [when, setWhen] = useState<keyof typeof SCHEDULES>("weekly");
  const [channel, setChannel] = useState(channels[0]);
  const [error, setError] = useState("");
  return (
    <form
      className="bq-subscribe"
      aria-label={t(locale, "subscribe")}
      onSubmit={async (e) => {
        e.preventDefault();
        const r = automationFromView(artifact.draft, manifest, { role: b.identity().role, schedule: SCHEDULES[when], channel });
        if (!r.automation) return setError(r.problems[0]?.message ?? "");
        const saved = await b.applyAutomation(r.automation, {});
        if (saved && "ok" in saved && !saved.ok) return setError(saved.message);
        b.toast(`${t(locale, "automationSaved")}: ${localize(r.automation.title, locale, manifest.defaultLocale)}`);
        onDone();
      }}
    >
      <label>
        {t(locale, "sendMe")}
        <select value={when} onChange={(e) => setWhen(e.target.value as keyof typeof SCHEDULES)}>
          {Object.keys(SCHEDULES).map((k) => (
            <option key={k} value={k}>
              {t(locale, `every_${k as keyof typeof SCHEDULES}`)}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t(locale, "by")}
        <select value={channel} onChange={(e) => setChannel(e.target.value)}>
          {channels.map((c) => (
            <option key={c} value={c}>
              {manifest.automations?.channels[c]?.label ?? c}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="bq-btn bq-small-btn">
        {t(locale, "subscribe").replace("…", "")}
      </button>
      <button type="button" className="bq-link" onClick={onDone}>
        {t(locale, "cancel")}
      </button>
      {error && (
        <p className="bq-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
