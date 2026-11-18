import { useMemo } from "react";
import type { Row } from "@bisque/ir";
import type { Spec } from "@bisque/spec";
import { localize } from "@bisque/spec";
import { compact, formatCell } from "../format";
import { t } from "../i18n";
import { clickProps, colLabel, fmtOf, label, niceMax, num, OTHER, type RendererProps, truncate, useChartWidth } from "./shared";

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

  // Drawn at the container's width (up to 680), so text stays 12px on a phone.
  const [box, width] = useChartWidth();
  const { cats, seriesKeys, val } = model;
  if (!cats.length) return null;
  const horizontal = kind === "bar" && (p.spec.encode.horizontal ?? cats.length > 10);
  const get = (c: string, s: string) => val.get(`${c}\u0000${s}`) ?? 0;
  const target = p.spec.encode.target;
  // The scale reaches the target too, so its line is always on the chart.
  const maxV = niceMax(Math.max(target?.value ?? 0, ...cats.map((c) => (stacked ? seriesKeys.reduce((a, s) => a + get(c, s), 0) : Math.max(...seriesKeys.map((s) => get(c, s)))))));
  const color = (i: number) => p.palette[i % p.palette.length];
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
  // Dates and months on the category axis read as dates ("29 Jun", "Jul 2026"), as they do in tables.
  const xFmt = fmtOf(p, x);
  const cat = (c: string) => (xFmt === "date" || xFmt === "month" ? formatCell(c, xFmt, p.locale) : c);
  const targetText = target ? `${target.label ? localize(target.label, p.locale, p.defaultLocale) : t(p.locale, "target")}: ${formatCell(target.value, fmt, p.locale)}` : "";
  const tip = (c: string, s: string) => `${cat(c)}${seriesKeys.length > 1 ? ` · ${series ? s : colLabel(p, s)}` : ""}: ${formatCell(get(c, s), fmt, p.locale)}`;

  if (horizontal) {
    const rowH = 22,
      W = width,
      left = Math.round(Math.min(170, W * 0.36)),
      H = cats.length * rowH + 24;
    const chars = Math.max(10, Math.floor((left - 12) / 6.6));
    const sx = (v: number) => (v / maxV) * (W - left - 60);
    return (
      <div ref={box}>
        <svg className="bq-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={localize(p.spec.title, p.locale, p.defaultLocale)}>
          {cats.map((c, i) => {
            let acc = 0;
            const y = i * rowH + 4;
            return (
              <g key={c} {...clickProps(click(c))}>
                <text x={left - 8} y={y + rowH / 2} textAnchor="end" dominantBaseline="middle" fontSize={12}>
                  {truncate(cat(c), Math.min(24, chars))}
                </text>
                {seriesKeys.map((s, j) => {
                  const w = sx(get(c, s));
                  const bh = stacked ? rowH - 6 : (rowH - 6) / seriesKeys.length;
                  const rect = (
                    <rect key={s} x={left + (stacked ? acc : 0)} y={y + (stacked ? 0 : j * bh)} width={Math.max(0, w)} height={bh} fill={color(j)} rx={2}>
                      <title>{tip(c, s)}</title>
                    </rect>
                  );
                  acc += w;
                  return rect;
                })}
                <text x={left + (stacked ? acc : sx(Math.max(...seriesKeys.map((s) => get(c, s))))) + 6} y={y + rowH / 2} dominantBaseline="middle" className="bq-axis">
                  {compact(seriesKeys.reduce((a, s) => a + (stacked ? get(c, s) : 0), 0) || Math.max(...seriesKeys.map((s) => get(c, s))), p.locale)}
                </text>
              </g>
            );
          })}
          {target && target.value > 0 && (
            <g className="bq-target">
              <line x1={sx(target.value) + left} x2={sx(target.value) + left} y1={0} y2={H - 20} />
              <text x={sx(target.value) + left + 4} y={H - 8} className="bq-axis">
                {targetText}
              </text>
            </g>
          )}
        </svg>
        {legend}
      </div>
    );
  }

  const W = width,
    H = 260,
    m = { l: 48, r: 12, t: 10, b: 52 };
  const iw = W - m.l - m.r,
    ih = H - m.t - m.b;
  const band = iw / cats.length;
  const sy = (v: number) => m.t + ih - (v / maxV) * ih;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * maxV);
  const rotate = cats.length > 6 || band < 56;
  return (
    <div ref={box}>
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
            {truncate(cat(c), 16)}
          </text>
        ))}
        {kind === "bar" &&
          cats.map((c, i) => {
            let acc = 0;
            const bw = stacked ? band * 0.7 : (band * 0.8) / seriesKeys.length;
            return (
              <g key={c} {...clickProps(click(c))}>
                {seriesKeys.map((s, j) => {
                  const v = get(c, s);
                  const x0 = m.l + band * i + (stacked ? band * 0.15 : band * 0.1 + j * bw);
                  const y0 = stacked ? sy(acc + v) : sy(v);
                  const h = stacked ? sy(acc) - sy(acc + v) : m.t + ih - sy(v);
                  acc += v;
                  return (
                    <rect key={s} x={x0} y={y0} width={bw} height={Math.max(0, h)} fill={color(j)} rx={2}>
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
              const line = pts.map((q, i) => `${i ? "L" : "M"}${q.x},${q.y}`).join(" ");
              const area = `${line} ${[...pts]
                .reverse()
                .map((q) => `L${q.x},${q.y0}`)
                .join(" ")} Z`;
              return (
                <g key={s}>
                  {kind === "area" && <path d={area} fill={color(j)} fillOpacity={0.25} />}
                  <path d={line} fill="none" stroke={color(j)} strokeWidth={2} />
                  {pts.map((q) => (
                    <circle key={q.c} cx={q.x} cy={q.y} r={3} fill={color(j)} {...clickProps(click(q.c))}>
                      <title>{tip(q.c, s)}</title>
                    </circle>
                  ))}
                </g>
              );
            });
          })()}
        {target && target.value > 0 && (
          <g className="bq-target">
            <line x1={m.l} x2={W - m.r} y1={sy(target.value)} y2={sy(target.value)} />
            <text x={W - m.r} y={sy(target.value) - 4} textAnchor="end" className="bq-axis">
              {targetText}
            </text>
          </g>
        )}
      </svg>
      {legend}
    </div>
  );
}
