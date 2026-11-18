import { useMemo } from "react";
import type { Row } from "@bisque/ir";
import type { Spec } from "@bisque/spec";
import { localize } from "@bisque/spec";
import { compact, formatCell } from "../format";
import { t } from "../i18n";
import { clickProps, colLabel, fmtOf, label, niceMax, num, PeriodChange, type RendererProps, TargetProgress, truncate, useChartWidth } from "./shared";

// ── Pie and donut ──────────────────────────────────────────────────────────

const DEFAULT_SLICES = 8;
const MAX_SLICES = 12;

export function PieChart(p: RendererProps<Extract<Spec, { component: "pie" }>>) {
  const { label: lab, value: val, donut } = p.spec.encode;
  const fmt = fmtOf(p, val, p.spec.encode.format);
  const slices = useMemo(() => {
    // Shares of a whole: negative and empty values are left out, equal labels add up.
    const by = new Map<string, { name: string; value: number; row: Row }>();
    for (const r of p.rows) {
      const v = num(r[val]);
      if (!(v > 0)) continue;
      const name = label(r[lab]);
      const cur = by.get(name);
      if (cur) cur.value += v;
      else by.set(name, { name, value: v, row: r });
    }
    const sorted = [...by.values()].sort((a, b) => b.value - a.value);
    const cap = Math.min(p.spec.otherBucket?.maxSlices ?? DEFAULT_SLICES, MAX_SLICES);
    if (sorted.length <= cap) return sorted;
    const rest = sorted.slice(cap - 1);
    return [...sorted.slice(0, cap - 1), { name: t(p.locale, "other"), value: rest.reduce((a, x) => a + x.value, 0), row: null as unknown as Row }];
  }, [p.rows, lab, val, p.spec.otherBucket, p.locale]);
  const total = slices.reduce((a, s) => a + s.value, 0);
  if (!total) return <p className="bq-muted bq-small">{t(p.locale, "empty")}</p>;
  const R = 90;
  const r0 = donut ? 52 : 0;
  let angle = -Math.PI / 2;
  const arcs = slices.map((s, i) => {
    const a0 = angle;
    const a1 = (angle += (s.value / total) * Math.PI * 2);
    return { ...s, a0, a1, color: p.palette[i % p.palette.length] };
  });
  const point = (a: number, r: number) => `${(100 + r * Math.cos(a)).toFixed(2)} ${(100 + r * Math.sin(a)).toFixed(2)}`;
  const path = (a0: number, a1: number): string => {
    // A full circle cannot be one arc; split it in two.
    if (a1 - a0 >= Math.PI * 2 - 1e-9) return `${path(a0, a0 + Math.PI)} ${path(a0 + Math.PI, a1)}`;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    return r0
      ? `M${point(a0, R)} A${R} ${R} 0 ${large} 1 ${point(a1, R)} L${point(a1, r0)} A${r0} ${r0} 0 ${large} 0 ${point(a0, r0)} Z`
      : `M100 100 L${point(a0, R)} A${R} ${R} 0 ${large} 1 ${point(a1, R)} Z`;
  };
  const pct = (v: number) => `${Math.round((v / total) * 1000) / 10}%`;
  return (
    <div className="bq-pie">
      <svg viewBox="0 0 200 200" className="bq-chart" role="img" aria-label={colLabel(p, val)} width="200" height="200">
        {arcs.map((s) => (
          <path
            key={s.name}
            d={path(s.a0, s.a1)}
            fill={s.color}
            stroke="var(--bq-surface-d)"
            strokeWidth="1"
            {...clickProps(s.row && p.onItemClick ? () => p.onItemClick!(s.row) : undefined)}
          >
            <title>{`${s.name}: ${formatCell(s.value, fmt, p.locale)} (${pct(s.value)})`}</title>
          </path>
        ))}
        {donut && (
          <text x="100" y="104" textAnchor="middle" className="bq-pie-total">
            {compact(total, p.locale)}
          </text>
        )}
      </svg>
      <ul className="bq-pie-legend">
        {arcs.map((s) => (
          <li key={s.name}>
            <span className="bq-swatch" style={{ background: s.color }} aria-hidden="true" />
            <span className="bq-pie-name">{truncate(s.name, 40)}</span>
            <span className="bq-num">{formatCell(s.value, fmt, p.locale)}</span>
            <span className="bq-muted">{pct(s.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── Scatter ────────────────────────────────────────────────────────────────

export function ScatterChart(p: RendererProps<Extract<Spec, { component: "scatter" }>>) {
  const { x, y, label: lab, series } = p.spec.encode;
  const pts = p.rows.filter((r) => r[x] != null && r[y] != null && Number.isFinite(num(r[x])) && Number.isFinite(num(r[y])));
  const [box, width] = useChartWidth(280, 520);
  if (!pts.length) return <p className="bq-muted bq-small">{t(p.locale, "empty")}</p>;
  const [W, H, L, B, T, Rm] = [width, 300, 52, 36, 10, 14];
  const range = (k: string) => {
    const vs = pts.map((r) => num(r[k]));
    const lo = Math.min(0, ...vs);
    const hi = niceMax(Math.max(...vs) - lo) + lo;
    return [lo, hi === lo ? lo + 1 : hi] as const;
  };
  const [x0, x1] = range(x);
  const [y0, y1] = range(y);
  const sx = (v: number) => L + ((v - x0) / (x1 - x0)) * (W - L - Rm);
  const sy = (v: number) => H - B - ((v - y0) / (y1 - y0)) * (H - B - T);
  const groups = series ? [...new Set(pts.map((r) => label(r[series])))] : [];
  const color = (r: Row) => (series ? p.palette[groups.indexOf(label(r[series])) % p.palette.length] : p.palette[0]);
  const ticks = (lo: number, hi: number) => [0, 0.25, 0.5, 0.75, 1].map((f) => lo + (hi - lo) * f);
  const fx = fmtOf(p, x);
  const fy = fmtOf(p, y);
  return (
    <div ref={box}>
      <svg viewBox={`0 0 ${W} ${H}`} className="bq-chart" role="img" aria-label={`${colLabel(p, y)} / ${colLabel(p, x)}`} width="100%">
        {ticks(y0, y1).map((v) => (
          <g key={`y${v}`}>
            <line x1={L} x2={W - Rm} y1={sy(v)} y2={sy(v)} stroke="var(--bq-border)" />
            <text x={L - 6} y={sy(v) + 4} textAnchor="end" className="bq-axis">
              {compact(v, p.locale)}
            </text>
          </g>
        ))}
        {ticks(x0, x1).map((v) => (
          <text key={`x${v}`} x={sx(v)} y={H - B + 16} textAnchor="middle" className="bq-axis">
            {compact(v, p.locale)}
          </text>
        ))}
        <text x={(L + W) / 2} y={H - 4} textAnchor="middle" className="bq-axis">
          {colLabel(p, x)}
        </text>
        {pts.map((r, i) => (
          <circle key={i} cx={sx(num(r[x]))} cy={sy(num(r[y]))} r="4.5" fill={color(r)} fillOpacity="0.8" {...clickProps(p.onItemClick ? () => p.onItemClick!(r) : undefined)}>
            <title>{`${lab ? `${label(r[lab])}: ` : ""}${colLabel(p, x)} ${formatCell(r[x], fx, p.locale)}, ${colLabel(p, y)} ${formatCell(r[y], fy, p.locale)}`}</title>
          </circle>
        ))}
      </svg>
      {series && (
        <div className="bq-legend">
          {groups.map((g, i) => (
            <span key={g}>
              <span className="bq-swatch" style={{ background: p.palette[i % p.palette.length] }} aria-hidden="true" /> {truncate(g, 30)}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Heatmap ────────────────────────────────────────────────────────────────

const MAX_HEAT = 40;

export function Heatmap(p: RendererProps<Extract<Spec, { component: "heatmap" }>>) {
  const { x, y, value } = p.spec.encode;
  const fmt = fmtOf(p, value, p.spec.encode.format);
  const xs = [...new Set(p.rows.map((r) => label(r[x])))].slice(0, MAX_HEAT);
  const ys = [...new Set(p.rows.map((r) => label(r[y])))].slice(0, MAX_HEAT);
  const cells = new Map<string, { v: number; row: Row }>();
  for (const r of p.rows) {
    const k = `${label(r[x])}\u0000${label(r[y])}`;
    const cur = cells.get(k);
    cells.set(k, { v: (cur?.v ?? 0) + num(r[value]), row: cur?.row ?? r });
  }
  const peak = Math.max(0, ...[...cells.values()].map((c) => Math.abs(c.v)));
  if (!xs.length || !ys.length) return <p className="bq-muted bq-small">{t(p.locale, "empty")}</p>;
  const base = p.palette[0];
  // One precision for the whole grid: whole numbers once the largest cell reaches a thousand.
  const show = (v: number) => formatCell(peak >= 1000 ? Math.round(v) : v, fmt, p.locale);
  return (
    <div className="bq-scroll">
      <table className="bq-table bq-heat">
        <thead>
          <tr>
            <th>
              {colLabel(p, y)} \ {colLabel(p, x)}
            </th>
            {xs.map((c) => (
              <th key={c} className="bq-num">
                {truncate(c, 18)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ys.map((rName) => (
            <tr key={rName}>
              <th scope="row">{truncate(rName, 28)}</th>
              {xs.map((cName) => {
                const c = cells.get(`${cName}\u0000${rName}`);
                // Shade from 8% to 85% of the first palette colour, by the cell's share of the largest.
                const share = c && peak ? Math.abs(c.v) / peak : 0;
                const style = c ? { background: `color-mix(in srgb, ${base} ${Math.round(8 + share * 77)}%, transparent)` } : undefined;
                return (
                  <td
                    key={cName}
                    className={`bq-num${share > 0.55 ? " bq-heat-strong" : ""}`}
                    style={style}
                    title={`${rName} · ${cName}: ${c ? show(c.v) : "—"}`}
                    {...(c && p.onItemClick ? clickProps(() => p.onItemClick!(c.row)) : {})}
                  >
                    {c ? show(c.v) : ""}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── Stats ──────────────────────────────────────────────────────────────────

export function Stats(p: RendererProps<Extract<Spec, { component: "stats" }>>) {
  const row = p.rows[0] ?? {};
  return (
    <div className="bq-stats">
      {p.spec.encode.items.map((it) => (
        <div key={it.value} className="bq-stat">
          <div className="bq-kpi">{formatCell(row[it.value], fmtOf(p, it.value, it.format), p.locale)}</div>
          <div className="bq-muted bq-small">{it.label ? localize(it.label, p.locale, p.defaultLocale) : colLabel(p, it.value)}</div>
          {p.spec.encode.compare && p.previous && (
            <PeriodChange
              value={row[it.value]}
              previous={p.previous[0]?.[it.value]}
              compare={p.spec.encode.compare}
              fmt={fmtOf(p, it.value, it.format)}
              locale={p.locale}
              defaultLocale={p.defaultLocale}
            />
          )}
          {it.target && <TargetProgress value={row[it.value]} target={it.target} fmt={fmtOf(p, it.value, it.format)} locale={p.locale} defaultLocale={p.defaultLocale} />}
        </div>
      ))}
    </div>
  );
}
