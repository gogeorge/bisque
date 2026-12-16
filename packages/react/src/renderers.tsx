import { useMemo, useState, type ReactNode } from "react";
import type { Column, Row } from "@bisquejs/ir";
import type { Bucket } from "@bisquejs/ir";
import type { ForecastFit, MetricsSpec, MetricValue, SeriesSpec, Spec, Tone } from "@bisquejs/spec";
import { forecastAlong, forecastBands } from "@bisquejs/spec";
import { compact, formatCell, type Fmt } from "./format";
import { localize } from "@bisquejs/spec";
import { clickProps, colLabel, fmtOf, label, niceMax, num, OTHER, TONE_FILL, toneClass, truncate } from "./chart-kit";
import { Funnel, Gauge, Heatmap, Pie, Scatter, Waterfall } from "./charts";

export { TONE_FILL } from "./chart-kit";

/**
 * The vetted L1 catalog (§4.3). Plain SVG and tables rendered by React, so
 * every artifact string is text (P6) and no generated code runs. Hosts that
 * want their own chart library can replace a component through
 * `renderers` on <BisqueSlot> (issue I4).
 */
export type RendererProps<S extends Spec = Spec> = {
  spec: S;
  rows: Row[];
  columns: Record<string, Column>;
  locale: string;
  defaultLocale: string;
  palette: string[];
  onItemClick?: (row: Row) => void;
  onEdit?: (row: Row, column: string, value: unknown) => Promise<boolean>;
  onAction?: (rows: { row: Row; inputs: Record<string, unknown> }[]) => Promise<void>;
  /** The highlight tone for a row (a KPI's single row, a bar's row), from the spec's `highlight` rules. */
  toneOf?: (row: Row) => Tone | undefined;
  /** The view's param values and today's date, for formulas a renderer evaluates (a gauge's scale). */
  params?: Record<string, unknown>;
  today?: string;
};

// ── Sankey ─────────────────────────────────────────────────────────────────

export function SankeyChart(p: RendererProps<Extract<Spec, { component: "sankey" }>>) {
  const { source, target, value, label: mode = "value" } = p.spec.encode;
  const model = useMemo(() => {
    const targetTotals = new Map<string, number>();
    for (const r of p.rows) targetTotals.set(label(r[target]), (targetTotals.get(label(r[target])) ?? 0) + num(r[value]));
    const max = p.spec.otherBucket?.maxTargets;
    const keep = new Set(
      [...targetTotals.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, max ?? Infinity)
        .map(([k]) => k),
    );
    const links = new Map<string, { s: string; t: string; v: number; row: Row | null }>();
    for (const r of p.rows) {
      const s = label(r[source]);
      const t = keep.has(label(r[target])) ? label(r[target]) : OTHER;
      const k = `${s}\u0000${t}`;
      const cur = links.get(k);
      if (cur) {
        cur.v += num(r[value]);
        cur.row = t === OTHER ? null : cur.row;
      } else links.set(k, { s, t, v: num(r[value]), row: t === OTHER ? null : r });
    }
    const L = [...links.values()].filter((l) => l.v > 0);
    const sTot = new Map<string, number>(),
      tTot = new Map<string, number>();
    for (const l of L) {
      sTot.set(l.s, (sTot.get(l.s) ?? 0) + l.v);
      tTot.set(l.t, (tTot.get(l.t) ?? 0) + l.v);
    }
    const order = (m: Map<string, number>) => [...m.entries()].sort((a, b) => (a[0] === OTHER ? 1 : b[0] === OTHER ? -1 : b[1] - a[1])).map(([k]) => k);
    return { links: L, sources: order(sTot), targets: order(tTot), sTot, tTot, total: L.reduce((a, l) => a + l.v, 0) };
  }, [p.rows, source, target, value, p.spec.otherBucket?.maxTargets]);

  if (!model.links.length) return null;
  const W = 680,
    gap = 6,
    nodeW = 10,
    labelW = 150;
  const n = Math.max(model.sources.length, model.targets.length);
  const H = Math.max(180, n * 24 + 20);
  const scale = (H - 20 - gap * (n - 1)) / model.total;
  const place = (keys: string[], totals: Map<string, number>) => {
    const used = keys.reduce((a, k) => a + totals.get(k)! * scale, 0) + gap * (keys.length - 1);
    let y = 10 + (H - 20 - used) / 2;
    const out = new Map<string, { y: number; h: number }>();
    for (const k of keys) {
      const h = Math.max(1, totals.get(k)! * scale);
      out.set(k, { y, h });
      y += h + gap;
    }
    return out;
  };
  const sPos = place(model.sources, model.sTot),
    tPos = place(model.targets, model.tTot);
  const xL = labelW,
    xR = W - labelW - nodeW;
  const sOff = new Map<string, number>(),
    tOff = new Map<string, number>();
  const colorOf = new Map(model.sources.map((s, i) => [s, p.palette[i % p.palette.length]]));
  const fmt = fmtOf(p, value);
  const sorted = [...model.links].sort((a, b) => model.sources.indexOf(a.s) - model.sources.indexOf(b.s) || model.targets.indexOf(a.t) - model.targets.indexOf(b.t));
  const share = (l: { s: string; t: string; v: number }) =>
    mode === "share-of-source"
      ? ` (${((l.v / model.sTot.get(l.s)!) * 100).toFixed(1)}% of ${l.s})`
      : mode === "share-of-total"
        ? ` (${((l.v / model.total) * 100).toFixed(1)}% of total)`
        : "";
  return (
    <svg className="bq-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={localize(p.spec.title, p.locale, p.defaultLocale)}>
      {sorted.map((l, i) => {
        const sp = sPos.get(l.s)!,
          tp = tPos.get(l.t)!;
        const h = l.v * scale;
        const y0 = sp.y + (sOff.get(l.s) ?? 0) + h / 2,
          y1 = tp.y + (tOff.get(l.t) ?? 0) + h / 2;
        sOff.set(l.s, (sOff.get(l.s) ?? 0) + h);
        tOff.set(l.t, (tOff.get(l.t) ?? 0) + h);
        const mx = (xL + nodeW + xR) / 2;
        const clickable = !!(l.row && p.onItemClick);
        return (
          <path
            key={i}
            d={`M${xL + nodeW},${y0} C${mx},${y0} ${mx},${y1} ${xR},${y1}`}
            fill="none"
            stroke={colorOf.get(l.s)}
            strokeOpacity={0.35}
            strokeWidth={Math.max(1, h)}
            {...clickProps(clickable ? () => p.onItemClick!(l.row!) : undefined)}
          >
            <title>{`${l.s} → ${l.t}: ${formatCell(l.v, fmt, p.locale)}${share(l)}`}</title>
          </path>
        );
      })}
      {model.sources.map((s) => {
        const q = sPos.get(s)!;
        return (
          <g key={`s-${s}`}>
            <rect x={xL} y={q.y} width={nodeW} height={q.h} fill={colorOf.get(s)} rx={2} />
            <text x={xL - 6} y={q.y + q.h / 2} textAnchor="end" dominantBaseline="middle" fontSize={12}>
              {truncate(s, 20)} <tspan className="bq-axis">{compact(model.sTot.get(s)!, p.locale)}</tspan>
            </text>
          </g>
        );
      })}
      {model.targets.map((t) => {
        const q = tPos.get(t)!;
        const row = model.links.find((l) => l.t === t)?.row;
        return (
          <g key={`t-${t}`} {...clickProps(row && p.onItemClick ? () => p.onItemClick!(row) : undefined)}>
            <rect x={xR} y={q.y} width={nodeW} height={q.h} fill="var(--bq-muted)" rx={2} />
            <text x={xR + nodeW + 6} y={q.y + q.h / 2} dominantBaseline="middle" fontSize={12}>
              {truncate(t, 20)} <tspan className="bq-axis">{compact(model.tTot.get(t)!, p.locale)}</tspan>
            </text>
          </g>
        );
      })}
    </svg>
  );
}

// ── Bar, line, area ────────────────────────────────────────────────────────

export function XYChart(p: RendererProps<Extract<Spec, { component: "bar" | "line" | "area" }>>) {
  const { x, series } = p.spec.encode;
  const ys = Array.isArray(p.spec.encode.y) ? p.spec.encode.y : [p.spec.encode.y];
  const kind = p.spec.component;
  const stacked = kind === "bar" ? !!p.spec.encode.stacked : kind === "area";
  // biome-ignore lint/correctness/useExhaustiveDependencies: ys is rebuilt each render; its joined value is what can change.
  const model = useMemo(() => {
    let cats = [...new Set(p.rows.map((r) => label(r[x])))];
    if (kind !== "bar") cats.sort();
    const seriesKeys = series ? [...new Set(p.rows.map((r) => label(r[series])))] : ys;
    const val = new Map<string, number>();
    const firstRow = new Map<string, Row>();
    for (const r of p.rows) {
      const c = label(r[x]);
      if (!firstRow.has(c)) firstRow.set(c, r);
      if (series) val.set(`${c}\u0000${label(r[series])}`, (val.get(`${c}\u0000${label(r[series])}`) ?? 0) + num(r[ys[0]]));
      else for (const y of ys) val.set(`${c}\u0000${y}`, (val.get(`${c}\u0000${y}`) ?? 0) + num(r[y]));
    }
    const maxCats = kind === "bar" ? p.spec.otherBucket?.maxCategories : undefined;
    if (maxCats && cats.length > maxCats) {
      const tot = (c: string) => seriesKeys.reduce((a, s) => a + (val.get(`${c}\u0000${s}`) ?? 0), 0);
      const sorted = [...cats].sort((a, b) => tot(b) - tot(a));
      const rest = sorted.slice(maxCats);
      for (const s of seriesKeys)
        val.set(
          `${OTHER}\u0000${s}`,
          rest.reduce((a, c) => a + (val.get(`${c}\u0000${s}`) ?? 0), 0),
        );
      cats = [...cats.filter((c) => !rest.includes(c)), OTHER];
    }
    return { cats, seriesKeys: seriesKeys.slice(0, 8), val, firstRow };
  }, [p.rows, x, series, ys.join("|"), kind, p.spec]);

  const { cats, seriesKeys, val } = model;
  // A forecast step: its rows are drawn dashed, with the likely range shaded and a note on how the method was chosen.
  const fc = kind !== "bar" && !series && !stacked ? [...(p.spec.steps ?? [])].reverse().find((x) => "forecast" in x) : undefined;
  const forecast = fc && "forecast" in fc ? fc.forecast : undefined;
  const projected = new Set(forecast ? cats.filter((c) => model.firstRow.get(c)?.[forecast.flag] === 1) : []);
  const bands = forecast ? forecastBands(forecast).filter((b) => seriesKeys.includes(b.col)) : [];
  const bandOf = (c: string, col: string) => {
    const b = bands.find((x) => x.col === col);
    const r = model.firstRow.get(c);
    if (!b || !r || !projected.has(c)) return null;
    const lo = r[b.low];
    const hi = r[b.high];
    return typeof lo === "number" && typeof hi === "number" ? { lo, hi } : null;
  };
  const bandValues = [...projected].flatMap((c) => seriesKeys.flatMap((s) => (bandOf(c, s) ? [bandOf(c, s)!.lo, bandOf(c, s)!.hi] : [])));
  if (!cats.length) return null;
  const horizontal = kind === "bar" && (p.spec.encode.horizontal ?? cats.length > 10);
  const get = (c: string, s: string) => val.get(`${c}\u0000${s}`) ?? 0;
  const maxV = niceMax(Math.max(...bandValues, ...cats.map((c) => (stacked ? seriesKeys.reduce((a, s) => a + get(c, s), 0) : Math.max(...seriesKeys.map((s) => get(c, s)))))));
  // Below zero (a loss, a negative margin): unstacked charts extend the axis down; stacks stay from zero.
  const lowest = stacked ? 0 : Math.min(0, ...bandValues, ...cats.flatMap((c) => seriesKeys.map((s) => get(c, s))));
  const minV = lowest < 0 ? -niceMax(-lowest) : 0;
  const span = maxV - minV;
  const color = (i: number) => p.palette[i % p.palette.length];
  // A single-series bar takes its row's highlight tone.
  const fillOf = (c: string, j: number) => {
    const t = kind === "bar" && !series && seriesKeys.length === 1 && model.firstRow.has(c) ? p.toneOf?.(model.firstRow.get(c)!) : undefined;
    return t ? TONE_FILL[t] : color(j);
  };
  const xFmt = fmtOf(p, x);
  const xText = (c: string) => (c === OTHER || c === "—" ? c : xFmt === "date" || xFmt === "month" ? formatCell(c, xFmt, p.locale) : c);
  const fmt = fmtOf(p, ys[0]);
  const legend = seriesKeys.length > 1 && (
    <div className="bq-legend">
      {seriesKeys.map((s, i) => (
        <span key={s}>
          <i style={{ background: color(i) }} />
          {series ? s : colLabel(p, s)}
        </span>
      ))}
    </div>
  );
  const click = (c: string) => (p.onItemClick && model.firstRow.has(c) ? () => p.onItemClick!(model.firstRow.get(c)!) : undefined);
  const tip = (c: string, s: string) => `${xText(c)}${seriesKeys.length > 1 ? ` · ${series ? s : colLabel(p, s)}` : ""}: ${formatCell(get(c, s), fmt, p.locale)}`;

  if (horizontal) {
    const rowH = 22,
      W = 680,
      left = 170,
      H = cats.length * rowH + 24;
    const sx = (v: number) => (v / span) * (W - left - 60);
    const zero = left + sx(-minV);
    return (
      <>
        <svg className="bq-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={localize(p.spec.title, p.locale, p.defaultLocale)}>
          {cats.map((c, i) => {
            let acc = 0;
            const y = i * rowH + 4;
            return (
              <g key={c} {...clickProps(click(c))}>
                <text x={left - 8} y={y + rowH / 2} textAnchor="end" dominantBaseline="middle" fontSize={12}>
                  {truncate(xText(c), 24)}
                </text>
                {seriesKeys.map((s, j) => {
                  const w = sx(get(c, s));
                  const bh = stacked ? rowH - 6 : (rowH - 6) / seriesKeys.length;
                  const rect = (
                    <rect
                      key={s}
                      x={stacked ? zero + acc : Math.min(zero, zero + w)}
                      y={y + (stacked ? 0 : j * bh)}
                      width={Math.max(0, Math.abs(w))}
                      height={bh}
                      fill={fillOf(c, j)}
                      rx={2}
                    >
                      <title>{tip(c, s)}</title>
                    </rect>
                  );
                  acc += w;
                  return rect;
                })}
                <text
                  x={zero + (stacked ? acc : Math.max(0, sx(Math.max(...seriesKeys.map((s) => get(c, s)))))) + 6}
                  y={y + rowH / 2}
                  dominantBaseline="middle"
                  className="bq-axis"
                >
                  {compact(seriesKeys.reduce((a, s) => a + (stacked ? get(c, s) : 0), 0) || Math.max(...seriesKeys.map((s) => get(c, s))), p.locale)}
                </text>
              </g>
            );
          })}
        </svg>
        {legend}
      </>
    );
  }

  const W = 680,
    H = 260,
    m = { l: 48, r: 12, t: 10, b: 52 };
  const iw = W - m.l - m.r,
    ih = H - m.t - m.b;
  const band = iw / cats.length;
  const sy = (v: number) => m.t + ih - ((v - minV) / span) * ih;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => minV + f * span);
  const rotate = cats.length > 6;
  return (
    <>
      <svg className="bq-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={localize(p.spec.title, p.locale, p.defaultLocale)}>
        {ticks.map((tv) => (
          <g key={tv}>
            <line x1={m.l} x2={W - m.r} y1={sy(tv)} y2={sy(tv)} stroke="var(--bq-border)" />
            <text x={m.l - 6} y={sy(tv)} textAnchor="end" dominantBaseline="middle" className="bq-axis">
              {compact(tv, p.locale)}
            </text>
          </g>
        ))}
        {cats.map((c, i) => (
          <text
            key={c}
            className="bq-axis"
            x={m.l + band * (i + 0.5)}
            y={H - m.b + 14}
            textAnchor={rotate ? "end" : "middle"}
            transform={rotate ? `rotate(-35 ${m.l + band * (i + 0.5)} ${H - m.b + 14})` : undefined}
          >
            {truncate(xText(c), 16)}
          </text>
        ))}
        {minV < 0 && <line x1={m.l} x2={W - m.r} y1={sy(0)} y2={sy(0)} stroke="var(--bq-ink-d, #333)" strokeOpacity={0.5} />}
        {kind === "bar" &&
          cats.map((c, i) => {
            let acc = 0;
            const bw = stacked ? band * 0.7 : (band * 0.8) / seriesKeys.length;
            return (
              <g key={c} {...clickProps(click(c))}>
                {seriesKeys.map((s, j) => {
                  const v = get(c, s);
                  const x0 = m.l + band * i + (stacked ? band * 0.15 : band * 0.1 + j * bw);
                  const y0 = stacked ? sy(acc + v) : sy(Math.max(0, v));
                  const h = stacked ? sy(acc) - sy(acc + v) : Math.abs(sy(v) - sy(0));
                  acc += v;
                  return (
                    <rect key={s} x={x0} y={y0} width={bw} height={Math.max(0, h)} fill={fillOf(c, j)} rx={2}>
                      <title>{tip(c, s)}</title>
                    </rect>
                  );
                })}
              </g>
            );
          })}
        {kind !== "bar" &&
          (() => {
            const base = cats.map(() => 0);
            return seriesKeys.map((s, j) => {
              const pts = cats.map((c, i) => {
                const v = get(c, s) + (stacked ? base[i] : 0);
                return { x: m.l + band * (i + 0.5), y: sy(v), y0: sy(stacked ? base[i] : 0), c, raw: get(c, s) };
              });
              if (stacked) cats.forEach((c, i) => (base[i] += get(c, s)));
              const path = (qs: typeof pts) => qs.map((q, i) => `${i ? "L" : "M"}${q.x},${q.y}`).join(" ");
              // Actual periods solid; forecast periods dashed, joined to the last actual one.
              const seen = pts.filter((q) => !projected.has(q.c));
              const ahead = pts.filter((q) => projected.has(q.c));
              const joined = seen.length && ahead.length ? [seen[seen.length - 1], ...ahead] : ahead;
              const line = path(seen.length ? seen : pts);
              const area = `${path(pts)} ${[...pts]
                .reverse()
                .map((q) => `L${q.x},${q.y0}`)
                .join(" ")} Z`;
              const ranged = ahead.filter((q) => bandOf(q.c, s));
              const anchor = seen.length ? [{ x: seen[seen.length - 1].x, hi: seen[seen.length - 1].y, lo: seen[seen.length - 1].y }] : [];
              const edge = [...anchor, ...ranged.map((q) => ({ x: q.x, hi: sy(bandOf(q.c, s)!.hi), lo: sy(bandOf(q.c, s)!.lo) }))];
              const shade =
                edge.length > 1
                  ? `${edge.map((q, i) => `${i ? "L" : "M"}${q.x},${q.hi}`).join(" ")} ${[...edge]
                      .reverse()
                      .map((q) => `L${q.x},${q.lo}`)
                      .join(" ")} Z`
                  : null;
              return (
                <g key={s}>
                  {kind === "area" && <path d={area} fill={color(j)} fillOpacity={0.25} />}
                  {shade && <path d={shade} fill={color(j)} fillOpacity={0.15} data-bisque-range={s} />}
                  <path d={line} fill="none" stroke={color(j)} strokeWidth={2} />
                  {ahead.length > 0 && <path d={path(joined)} fill="none" stroke={color(j)} strokeWidth={2} strokeDasharray="5 4" data-bisque-forecast={s} />}
                  {pts.map((q) => (
                    <circle key={q.c} cx={q.x} cy={q.y} r={3} fill={projected.has(q.c) ? "var(--bq-surface, #fff)" : color(j)} stroke={color(j)} {...clickProps(click(q.c))}>
                      <title>
                        {tip(q.c, s)}
                        {bandOf(q.c, s) ? ` (${formatCell(bandOf(q.c, s)!.lo, fmt, p.locale)} – ${formatCell(bandOf(q.c, s)!.hi, fmt, p.locale)})` : ""}
                      </title>
                    </circle>
                  ))}
                </g>
              );
            });
          })()}
      </svg>
      {legend}
      {forecast && projected.size > 0 && <ForecastNote p={p} forecast={forecast} cols={seriesKeys} projected={projected} />}
    </>
  );
}

type ForecastDef = { along: string; cols: string[]; periods: number; flag: string; method?: "auto" | "linear" | "trend" | "seasonal"; season?: number; range?: number };

const METHOD_WORDS: Record<ForecastFit["method"], (season: number | null, unit: string) => string> = {
  linear: () => "a straight line",
  trend: () => "the recent trend, fading out",
  seasonal: (m, unit) => `the trend plus a pattern that repeats every ${m} ${unit}s`,
};

/**
 * How the forecast was made, worked out again in the browser from the same
 * rows: which method, and how far off it was on the latest periods when they
 * were held back. Nothing here leaves the page.
 */
function ForecastNote(props: { p: RendererProps; forecast: ForecastDef; cols: string[]; projected: Set<string> }) {
  const { p, forecast } = props;
  const note = useMemo(() => {
    const bucket = p.columns[forecast.along]?.bucket as Bucket | undefined;
    const actual = p.rows
      .filter((r) => r[forecast.flag] !== 1 && typeof r[forecast.along] === "string")
      .sort((a, b) => String(a[forecast.along]).localeCompare(String(b[forecast.along])));
    if (!actual.length) return null;
    const additive = new Set(Object.entries(p.columns).flatMap(([k, c]) => (c.measure && (c.measure.agg === "sum" || c.measure.agg === "count") ? [k] : [])));
    const fits = forecastAlong(actual, { ...forecast, cols: forecast.cols.filter((c) => props.cols.includes(c)) }, bucket ?? "month", additive);
    const unit = bucket ?? "period";
    return Object.entries(fits).flatMap(([col, f]) => {
      if (!f) return [];
      const what = METHOD_WORDS[f.method](f.season, unit);
      const check =
        f.error !== null && f.heldOut
          ? `; on the last ${f.heldOut} ${unit}${f.heldOut === 1 ? "" : "s"}, held back and predicted, it was off by ${f.error < 1 ? "under 1" : Math.round(f.error)}% on average`
          : "";
      return [`${colLabel(p, col)}: forecast from ${what}${check}.`];
    });
  }, [p, forecast, props.cols]);
  if (!note?.length) return null;
  return (
    <div className="bq-muted bq-small" data-bisque-forecast-note>
      {note.map((n) => (
        <p key={n} style={{ margin: "2px 0" }}>
          {n}
        </p>
      ))}
      {forecast.range !== 0 && <p style={{ margin: "2px 0" }}>Dashed: forecast. Shaded: where it should land {forecast.range ?? 80}% of the time.</p>}
    </div>
  );
}

// ── KPI ───────────────────────────────────────────────────────────────────

export function Kpi(p: RendererProps<Extract<Spec, { component: "kpi" }>>) {
  const row = p.rows[0];
  const v = row?.[p.spec.encode.value];
  const tone = row ? p.toneOf?.(row) : undefined;
  return (
    <div>
      <div className={`bq-kpi${toneClass(tone)}`} data-tone={tone}>
        {formatCell(v, fmtOf(p, p.spec.encode.value, p.spec.encode.format), p.locale)}
      </div>
      {p.spec.encode.label && <div className="bq-muted bq-small">{localize(p.spec.encode.label, p.locale, p.defaultLocale)}</div>}
    </div>
  );
}

// ── Table, grid, action table ──────────────────────────────────────────────

type Col = { field: string; label?: Record<string, string>; format?: Fmt };

function isNumeric(p: RendererProps, c: Col) {
  const f = fmtOf(p, c.field, c.format);
  return f === "number" || f === "money" || f === "percent";
}

export function Table(p: RendererProps<Extract<Spec, { component: "table" }>>) {
  return <DataTable p={p} columns={p.spec.encode.columns} />;
}

function DataTable({
  p,
  columns,
  rowKey,
  cell,
  lead,
  trail,
}: {
  p: RendererProps;
  columns: Col[];
  rowKey?: string;
  cell?: (row: Row, c: Col) => ReactNode | undefined;
  lead?: { head: ReactNode; cell: (row: Row, i: number) => ReactNode };
  trail?: { head: ReactNode[]; cell: (row: Row, i: number) => ReactNode[] };
}) {
  return (
    <div className="bq-scroll">
      <table className="bq-table">
        <thead>
          <tr>
            {lead && <th>{lead.head}</th>}
            {columns.map((c) => (
              <th key={c.field} className={isNumeric(p, c) ? "bq-num" : undefined}>
                {colLabel(p, c.field, c.label)}
              </th>
            ))}
            {trail?.head.map((h, i) => (
              <th key={`t${i}`}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {p.rows.map((row, i) => (
            <tr
              key={rowKey ? String(row[rowKey]) : i}
              className={`${p.onItemClick ? "bq-clickable" : ""}${toneClass(p.toneOf?.(row))}`.trim() || undefined}
              data-tone={p.toneOf?.(row)}
              onClick={p.onItemClick && !lead ? () => p.onItemClick!(row) : undefined}
            >
              {lead && <td>{lead.cell(row, i)}</td>}
              {columns.map((c) => (
                <td key={c.field} className={isNumeric(p, c) ? "bq-num" : undefined}>
                  {cell?.(row, c) ?? formatCell(row[c.field], fmtOf(p, c.field, c.format), p.locale)}
                </td>
              ))}
              {trail?.cell(row, i).map((x, j) => (
                <td key={`t${j}`}>{x}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Grid(p: RendererProps<Extract<Spec, { component: "grid" }>>) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const rowKey = p.spec.encode.rowKey;
  return (
    <DataTable
      p={p}
      columns={p.spec.encode.columns}
      rowKey={rowKey}
      cell={(row, c) => {
        const col = p.spec.encode.columns.find((x) => x.field === c.field)!;
        if (!col.edit || !p.onEdit) return undefined;
        const k = `${String(row[rowKey])}|${c.field}`;
        if (editing !== k)
          return (
            <button
              type="button"
              className="bq-link"
              onClick={(e) => {
                e.stopPropagation();
                setEditing(k);
                setDraft(String(row[c.field] ?? ""));
              }}
            >
              {formatCell(row[c.field], fmtOf(p, c.field, c.format), p.locale)} ✎
            </button>
          );
        const commit = async () => {
          const numeric = p.columns[c.field]?.type === "number";
          const v = numeric ? Number(draft) : draft;
          setEditing(null);
          if (numeric && !Number.isFinite(v as number)) return;
          await p.onEdit!(row, c.field, v);
        };
        return (
          <input
            // biome-ignore lint/a11y/noAutofocus: the user just clicked this cell to edit it.
            autoFocus
            type={p.columns[c.field]?.type === "number" ? "number" : "text"}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
              if (e.key === "Escape") setEditing(null);
            }}
          />
        );
      }}
    />
  );
}

export function ActionTable(p: RendererProps<Extract<Spec, { component: "actionTable" }>>) {
  const { rowKey, inputs = [], action } = p.spec.encode;
  const keyOf = (r: Row) => String(r[rowKey]);
  const [unselected, setUnselected] = useState<Set<string>>(new Set());
  const [values, setValues] = useState<Record<string, Record<string, unknown>>>({});
  const [busy, setBusy] = useState(false);
  const selected = p.rows.filter((r) => !unselected.has(keyOf(r)));
  const inputOf = (r: Row) => Object.fromEntries(inputs.map((i) => [i.name, values[keyOf(r)]?.[i.name] ?? i.default ?? (i.type === "number" ? 0 : "")]));
  const actionLabel = localize(action.label, p.locale, p.defaultLocale);
  return (
    <div>
      <DataTable
        p={p}
        columns={p.spec.encode.columns}
        rowKey={rowKey}
        lead={{
          head: (
            <input
              type="checkbox"
              aria-label="Select all"
              checked={selected.length === p.rows.length}
              onChange={(e) => setUnselected(e.target.checked ? new Set() : new Set(p.rows.map(keyOf)))}
            />
          ),
          cell: (r) => (
            <input
              type="checkbox"
              aria-label="Select row"
              checked={!unselected.has(keyOf(r))}
              onChange={(e) => {
                const s = new Set(unselected);
                if (e.target.checked) s.delete(keyOf(r));
                else s.add(keyOf(r));
                setUnselected(s);
              }}
            />
          ),
        }}
        trail={{
          head: inputs.map((i) => localize(i.label, p.locale, p.defaultLocale)),
          cell: (r) =>
            inputs.map((i) => (
              <input
                key={i.name}
                type={i.type}
                min={i.min}
                max={i.max}
                aria-label={localize(i.label, p.locale, p.defaultLocale)}
                value={String(inputOf(r)[i.name])}
                onChange={(e) => setValues((v) => ({ ...v, [keyOf(r)]: { ...v[keyOf(r)], [i.name]: i.type === "number" ? Number(e.target.value) : e.target.value } }))}
              />
            )),
        }}
      />
      <div className="bq-actions">
        <button
          type="button"
          className="bq-btn bq-primary"
          disabled={!selected.length || busy || !p.onAction}
          onClick={async () => {
            setBusy(true);
            try {
              await p.onAction!(selected.map((row) => ({ row, inputs: inputOf(row) })));
            } finally {
              setBusy(false);
            }
          }}
        >
          {actionLabel} ({selected.length})
        </button>
      </div>
    </div>
  );
}

// ── Board cards: calculator metrics and what-if series ─────────────────────

export type MetricsProps = { spec: MetricsSpec; values: MetricValue[]; locale: string; defaultLocale: string };

/** KPI cards computed from the board's inputs. */
export function MetricCards({ spec, values, locale, defaultLocale }: MetricsProps) {
  return (
    <div className="bq-metrics">
      {spec.items.map((it, i) => {
        const v = values[i];
        return (
          <div key={it.id} className={`bq-metric${toneClass(v?.tone)}`} data-tone={v?.tone} data-metric={it.id}>
            <div className="bq-muted bq-small">{localize(it.label, locale, defaultLocale)}</div>
            <div className="bq-kpi">{formatCell(v?.value ?? null, it.format ?? "number", locale)}</div>
          </div>
        );
      })}
    </div>
  );
}

export type SeriesProps = { spec: SeriesSpec; rows: Row[]; mark: number | null; locale: string; defaultLocale: string; palette: string[] };

/** Lines over a numeric x range, with an optional marked point (the break-even volume). */
export function SeriesChart({ spec, rows, mark, locale, defaultLocale, palette }: SeriesProps) {
  if (rows.length < 2) return null;
  const W = 680,
    H = 260,
    m = { l: 56, r: 16, t: 12, b: 40 };
  const iw = W - m.l - m.r,
    ih = H - m.t - m.b;
  const xs = rows.map((r) => num(r.x));
  const [x0, x1] = [xs[0], xs[xs.length - 1]];
  const vals = rows.flatMap((r) => spec.lines.map((l) => r[l.id])).filter((v): v is number => typeof v === "number");
  if (!vals.length) return null;
  const hiRaw = Math.max(0, ...vals);
  const loRaw = Math.min(0, ...vals);
  const hi = niceMax(hiRaw);
  const lo = loRaw < 0 ? -niceMax(-loRaw) : 0;
  const sx = (x: number) => m.l + ((x - x0) / (x1 - x0 || 1)) * iw;
  const sy = (v: number) => m.t + ih - ((v - lo) / (hi - lo || 1)) * ih;
  const xFmt = spec.x.format ?? "number";
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => lo + f * (hi - lo));
  const xTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => x0 + f * (x1 - x0));
  const loc = (t: Record<string, string>) => localize(t, locale, defaultLocale);
  return (
    <>
      <svg className="bq-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={loc(spec.title)}>
        {yTicks.map((tv) => (
          <g key={`y${tv}`}>
            <line x1={m.l} x2={W - m.r} y1={sy(tv)} y2={sy(tv)} stroke="var(--bq-border)" />
            <text x={m.l - 6} y={sy(tv)} textAnchor="end" dominantBaseline="middle" className="bq-axis">
              {compact(tv, locale)}
            </text>
          </g>
        ))}
        {xTicks.map((tv) => (
          <text key={`x${tv}`} x={sx(tv)} y={H - m.b + 16} textAnchor="middle" className="bq-axis">
            {compact(tv, locale)}
          </text>
        ))}
        <text x={m.l + iw / 2} y={H - 6} textAnchor="middle" className="bq-axis">
          {loc(spec.x.label)}
        </text>
        {lo < 0 && <line x1={m.l} x2={W - m.r} y1={sy(0)} y2={sy(0)} stroke="var(--bq-ink-d, #333)" strokeOpacity={0.5} />}
        {spec.lines.map((l, j) => {
          const pts = rows.filter((r) => typeof r[l.id] === "number");
          const d = pts.map((r, i) => `${i ? "L" : "M"}${sx(num(r.x))},${sy(num(r[l.id]))}`).join(" ");
          return <path key={l.id} d={d} fill="none" stroke={palette[j % palette.length]} strokeWidth={2} data-line={l.id} />;
        })}
        {mark !== null && mark >= x0 && mark <= x1 && spec.mark && (
          <g data-mark={mark}>
            <line x1={sx(mark)} x2={sx(mark)} y1={m.t} y2={m.t + ih} stroke="var(--bq-ink-d, #333)" strokeDasharray="4 3" />
            <text x={sx(mark) + 4} y={m.t + 12} className="bq-axis">
              {loc(spec.mark.label)}: {formatCell(mark, xFmt, locale)}
            </text>
          </g>
        )}
      </svg>
      <div className="bq-legend">
        {spec.lines.map((l, j) => (
          <span key={l.id}>
            <i style={{ background: palette[j % palette.length] }} />
            {loc(l.label)}
          </span>
        ))}
      </div>
    </>
  );
}

export type RendererMap = { [K in Spec["component"]]?: (p: RendererProps<Extract<Spec, { component: K }>>) => ReactNode };

export const DEFAULT_RENDERERS: Required<RendererMap> = {
  sankey: SankeyChart,
  bar: XYChart,
  line: XYChart,
  area: XYChart,
  table: Table,
  kpi: Kpi,
  grid: Grid,
  actionTable: ActionTable,
  pie: Pie,
  scatter: Scatter,
  heatmap: Heatmap,
  funnel: Funnel,
  waterfall: Waterfall,
  gauge: Gauge,
};
