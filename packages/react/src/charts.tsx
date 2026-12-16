import { useMemo } from "react";
import type { Row } from "@bisquejs/ir";
import { evalExpr, localize, type Spec } from "@bisquejs/spec";
import { clickProps, colLabel, fmtOf, label, niceRange, num, OTHER, TONE_FILL, toneClass, truncate } from "./chart-kit";
import { compact, formatCell } from "./format";
import type { RendererProps } from "./renderers";

/**
 * Pie, scatter, heatmap, funnel, waterfall and gauge: plain SVG like the
 * rest of the catalog. Every string is rendered as text, colours come from
 * the host's palette or tone variables, and a click only calls back.
 */

type P<K extends Spec["component"]> = RendererProps<Extract<Spec, { component: K }>>;

const W = 680;
const aria = (p: RendererProps) => localize(p.spec.title, p.locale, p.defaultLocale);

// ── Pie / donut ───────────────────────────────────────────────────────────

/** More than this many slices: the smallest are drawn as one "Other" slice. */
const MAX_SLICES = 12;

export function Pie(p: P<"pie">) {
  const { label: lab, value, donut } = p.spec.encode;
  const slices = useMemo(() => {
    const all = p.rows.map((r) => ({ name: label(r[lab]), v: num(r[value]), row: r as Row | null })).filter((s) => s.v > 0);
    if (all.length <= MAX_SLICES) return all;
    const sorted = [...all].sort((a, b) => b.v - a.v);
    const rest = sorted.slice(MAX_SLICES - 1);
    return [...sorted.slice(0, MAX_SLICES - 1), { name: OTHER, v: rest.reduce((a, s) => a + s.v, 0), row: null }];
  }, [p.rows, lab, value]);
  const total = slices.reduce((a, s) => a + s.v, 0);
  if (!total) return null;
  const fmt = fmtOf(p, value, p.spec.encode.format);
  const H = Math.max(220, slices.length * 22 + 20);
  const r = 100;
  const cx = 130;
  const cy = H / 2;
  const inner = donut ? r * 0.58 : 0;
  let a0 = -Math.PI / 2;
  const pt = (rad: number, a: number) => `${cx + rad * Math.cos(a)},${cy + rad * Math.sin(a)}`;
  const fill = (s: (typeof slices)[number], i: number) => {
    const t = s.row ? p.toneOf?.(s.row) : undefined;
    return t ? TONE_FILL[t] : s.name === OTHER ? "var(--bq-muted)" : p.palette[i % p.palette.length];
  };
  return (
    <svg className="bq-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria(p)}>
      {slices.map((s, i) => {
        const a1 = a0 + (s.v / total) * Math.PI * 2;
        const large = a1 - a0 > Math.PI ? 1 : 0;
        // A single whole slice is a full ring; an arc from a point to itself draws nothing.
        const whole = slices.length === 1;
        const d = whole
          ? `M${pt(r, 0)} A${r},${r} 0 1 1 ${pt(r, Math.PI)} A${r},${r} 0 1 1 ${pt(r, 0)}${inner ? ` M${pt(inner, 0)} A${inner},${inner} 0 1 0 ${pt(inner, Math.PI)} A${inner},${inner} 0 1 0 ${pt(inner, 0)}` : ""} Z`
          : inner
            ? `M${pt(r, a0)} A${r},${r} 0 ${large} 1 ${pt(r, a1)} L${pt(inner, a1)} A${inner},${inner} 0 ${large} 0 ${pt(inner, a0)} Z`
            : `M${cx},${cy} L${pt(r, a0)} A${r},${r} 0 ${large} 1 ${pt(r, a1)} Z`;
        a0 = a1;
        return (
          <path
            key={`${s.name}-${i}`}
            d={d}
            fill={fill(s, i)}
            fillRule="evenodd"
            stroke="var(--bq-surface, #fff)"
            strokeWidth={1}
            {...clickProps(s.row && p.onItemClick ? () => p.onItemClick!(s.row!) : undefined)}
          >
            <title>{`${s.name}: ${formatCell(s.v, fmt, p.locale)} (${((s.v / total) * 100).toFixed(1)}%)`}</title>
          </path>
        );
      })}
      {donut && (
        <text x={cx} y={cy} textAnchor="middle" dominantBaseline="middle" fontSize={16} fontWeight={600}>
          {compact(total, p.locale)}
        </text>
      )}
      {slices.map((s, i) => (
        <g key={`l-${s.name}-${i}`} transform={`translate(270, ${cy - (slices.length * 22) / 2 + i * 22})`}>
          <rect width={12} height={12} y={2} rx={2} fill={fill(s, i)} />
          <text x={18} y={12} fontSize={12}>
            {truncate(s.name, 30)}{" "}
            <tspan className="bq-axis">
              {formatCell(s.v, fmt, p.locale)} · {((s.v / total) * 100).toFixed(1)}%
            </tspan>
          </text>
        </g>
      ))}
    </svg>
  );
}

// ── Scatter ───────────────────────────────────────────────────────────────

export function Scatter(p: P<"scatter">) {
  const { x, y, size, label: lab, series } = p.spec.encode;
  const pts = p.rows.filter((r) => typeof r[x] === "number" && typeof r[y] === "number");
  if (!pts.length) return null;
  const H = 300;
  const m = { l: 56, r: 16, t: 12, b: 40 };
  const xr = niceRange(pts.map((r) => r[x] as number));
  const yr = niceRange(pts.map((r) => r[y] as number));
  const sx = (v: number) => m.l + ((v - xr.lo) / (xr.hi - xr.lo || 1)) * (W - m.l - m.r);
  const sy = (v: number) => H - m.b - ((v - yr.lo) / (yr.hi - yr.lo || 1)) * (H - m.t - m.b);
  const maxSize = size ? Math.max(...pts.map((r) => Math.abs(num(r[size])))) || 1 : 1;
  const radius = (r: Row) => (size ? 3 + Math.sqrt(Math.abs(num(r[size])) / maxSize) * 11 : 5);
  const groups = series ? [...new Set(pts.map((r) => label(r[series])))] : [];
  const color = (r: Row) => {
    const t = p.toneOf?.(r);
    if (t) return TONE_FILL[t];
    return p.palette[(series ? groups.indexOf(label(r[series])) : 0) % p.palette.length];
  };
  const xf = fmtOf(p, x, p.spec.encode.xFormat);
  const yf = fmtOf(p, y, p.spec.encode.format);
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  return (
    <>
      <svg className="bq-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria(p)}>
        {ticks.map((f) => {
          const yv = yr.lo + f * (yr.hi - yr.lo);
          const xv = xr.lo + f * (xr.hi - xr.lo);
          return (
            <g key={f}>
              <line x1={m.l} x2={W - m.r} y1={sy(yv)} y2={sy(yv)} stroke="var(--bq-border)" />
              <text x={m.l - 6} y={sy(yv)} textAnchor="end" dominantBaseline="middle" className="bq-axis">
                {compact(yv, p.locale)}
              </text>
              <text x={sx(xv)} y={H - m.b + 14} textAnchor="middle" className="bq-axis">
                {compact(xv, p.locale)}
              </text>
            </g>
          );
        })}
        <text x={(m.l + W - m.r) / 2} y={H - 6} textAnchor="middle" className="bq-axis">
          {colLabel(p, x)}
        </text>
        <text x={12} y={(m.t + H - m.b) / 2} textAnchor="middle" className="bq-axis" transform={`rotate(-90 12 ${(m.t + H - m.b) / 2})`}>
          {colLabel(p, y)}
        </text>
        {pts.map((r, i) => (
          <circle
            key={i}
            cx={sx(r[x] as number)}
            cy={sy(r[y] as number)}
            r={radius(r)}
            fill={color(r)}
            fillOpacity={0.75}
            {...clickProps(p.onItemClick ? () => p.onItemClick!(r) : undefined)}
          >
            <title>{`${lab ? `${label(r[lab])}: ` : ""}${colLabel(p, x)} ${formatCell(r[x], xf, p.locale)}, ${colLabel(p, y)} ${formatCell(r[y], yf, p.locale)}${size ? `, ${colLabel(p, size)} ${formatCell(r[size], fmtOf(p, size), p.locale)}` : ""}`}</title>
          </circle>
        ))}
      </svg>
      {groups.length > 1 && (
        <div className="bq-legend">
          {groups.map((g, i) => (
            <span key={g}>
              <i style={{ background: p.palette[i % p.palette.length] }} />
              {g}
            </span>
          ))}
        </div>
      )}
    </>
  );
}

// ── Heatmap ───────────────────────────────────────────────────────────────

export function Heatmap(p: P<"heatmap">) {
  const { x, y, value } = p.spec.encode;
  const model = useMemo(() => {
    const xs = [...new Set(p.rows.map((r) => label(r[x])))].sort();
    const ys = [...new Set(p.rows.map((r) => label(r[y])))].sort();
    const cell = new Map<string, { v: number; row: Row }>();
    for (const r of p.rows) {
      const k = `${label(r[x])}\u0000${label(r[y])}`;
      const cur = cell.get(k);
      cell.set(k, { v: (cur?.v ?? 0) + num(r[value]), row: cur?.row ?? r });
    }
    return { xs: xs.slice(0, 40), ys: ys.slice(0, 40), cell };
  }, [p.rows, x, y, value]);
  const { xs, ys, cell } = model;
  if (!xs.length || !ys.length) return null;
  const vals = [...cell.values()].map((c) => c.v);
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const left = 150;
  const top = 50;
  const cw = Math.max(14, Math.min(60, (W - left - 10) / xs.length));
  const ch = 22;
  const H = top + ys.length * ch + 10;
  const fmt = fmtOf(p, value, p.spec.encode.format);
  const xfmt = fmtOf(p, x);
  const yfmt = fmtOf(p, y);
  const text = (v: string, f: typeof fmt) => (f === "date" || f === "month" ? formatCell(v, f, p.locale) : v);
  return (
    <svg className="bq-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria(p)}>
      {xs.map((c, i) => (
        <text key={c} x={left + i * cw + cw / 2} y={top - 6} textAnchor="start" className="bq-axis" transform={`rotate(-40 ${left + i * cw + cw / 2} ${top - 6})`}>
          {truncate(text(c, xfmt), 14)}
        </text>
      ))}
      {ys.map((r, j) => (
        <g key={r}>
          <text x={left - 6} y={top + j * ch + ch / 2} textAnchor="end" dominantBaseline="middle" fontSize={12}>
            {truncate(text(r, yfmt), 22)}
          </text>
          {xs.map((c, i) => {
            const hit = cell.get(`${c}\u0000${r}`);
            const share = hit && hi > lo ? (hit.v - lo) / (hi - lo) : hit ? 1 : 0;
            return (
              <rect
                key={c}
                x={left + i * cw}
                y={top + j * ch}
                width={cw - 2}
                height={ch - 2}
                rx={2}
                fill={hit ? p.palette[0] : "var(--bq-border)"}
                fillOpacity={hit ? 0.12 + share * 0.88 : 0.4}
                {...clickProps(hit && p.onItemClick ? () => p.onItemClick!(hit.row) : undefined)}
              >
                <title>{`${text(c, xfmt)} · ${text(r, yfmt)}: ${hit ? formatCell(hit.v, fmt, p.locale) : "—"}`}</title>
              </rect>
            );
          })}
        </g>
      ))}
    </svg>
  );
}

// ── Funnel ────────────────────────────────────────────────────────────────

export function Funnel(p: P<"funnel">) {
  const { stage, value } = p.spec.encode;
  const rows = p.rows.slice(0, 20);
  if (!rows.length) return null;
  const first = num(rows[0][value]);
  const max = Math.max(...rows.map((r) => num(r[value])), 1);
  const fmt = fmtOf(p, value, p.spec.encode.format);
  const rowH = 34;
  const H = rows.length * rowH + 8;
  const mid = 380;
  const half = 200;
  return (
    <svg className="bq-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria(p)}>
      {rows.map((r, i) => {
        const v = num(r[value]);
        const w = Math.max(2, (Math.max(0, v) / max) * half);
        const t = p.toneOf?.(r);
        const kept = first ? `${((v / first) * 100).toFixed(1)}%` : "—";
        return (
          <g key={i} {...clickProps(p.onItemClick ? () => p.onItemClick!(r) : undefined)}>
            <rect x={mid - w} y={i * rowH + 4} width={w * 2} height={rowH - 6} rx={3} fill={t ? TONE_FILL[t] : p.palette[0]} fillOpacity={1 - i * (0.5 / rows.length)} />
            <text x={mid - half - 12} y={i * rowH + 4 + (rowH - 6) / 2} textAnchor="end" dominantBaseline="middle" fontSize={12}>
              {truncate(label(r[stage]), 22)}
            </text>
            <text x={mid + half + 12} y={i * rowH + 4 + (rowH - 6) / 2} dominantBaseline="middle" fontSize={12}>
              {formatCell(v, fmt, p.locale)} <tspan className="bq-axis">{i ? kept : ""}</tspan>
            </text>
            <title>{`${label(r[stage])}: ${formatCell(v, fmt, p.locale)}${i ? ` (${kept} of the first stage)` : ""}`}</title>
          </g>
        );
      })}
    </svg>
  );
}

// ── Waterfall ─────────────────────────────────────────────────────────────

export function Waterfall(p: P<"waterfall">) {
  const { x, value, total } = p.spec.encode;
  const rows = p.rows.slice(0, 40);
  if (!rows.length) return null;
  const steps: { name: string; from: number; to: number; row: Row | null; isTotal?: boolean }[] = [];
  let acc = 0;
  for (const r of rows) {
    const v = num(r[value]);
    steps.push({ name: label(r[x]), from: acc, to: acc + v, row: r });
    acc += v;
  }
  if (total) steps.push({ name: localize(total, p.locale, p.defaultLocale), from: 0, to: acc, row: null, isTotal: true });
  const range = niceRange(steps.flatMap((s) => [s.from, s.to]));
  const H = 280;
  const m = { l: 56, r: 12, t: 10, b: 60 };
  const band = (W - m.l - m.r) / steps.length;
  const sy = (v: number) => m.t + (H - m.t - m.b) - ((v - range.lo) / (range.hi - range.lo || 1)) * (H - m.t - m.b);
  const fmt = fmtOf(p, value, p.spec.encode.format);
  const xf = fmtOf(p, x);
  const name = (s: string) => (xf === "date" || xf === "month" ? formatCell(s, xf, p.locale) : s);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => range.lo + f * (range.hi - range.lo));
  return (
    <svg className="bq-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria(p)}>
      {ticks.map((tv) => (
        <g key={tv}>
          <line x1={m.l} x2={W - m.r} y1={sy(tv)} y2={sy(tv)} stroke={tv === 0 ? "var(--bq-ink-d, #888)" : "var(--bq-border)"} />
          <text x={m.l - 6} y={sy(tv)} textAnchor="end" dominantBaseline="middle" className="bq-axis">
            {compact(tv, p.locale)}
          </text>
        </g>
      ))}
      {steps.map((s, i) => {
        const up = s.to >= s.from;
        const t = s.row ? p.toneOf?.(s.row) : undefined;
        const fill = s.isTotal ? "var(--bq-ink-d, #555)" : t ? TONE_FILL[t] : up ? TONE_FILL.good : TONE_FILL.bad;
        const y0 = sy(Math.max(s.from, s.to));
        const h = Math.max(1, Math.abs(sy(s.from) - sy(s.to)));
        const cx = m.l + i * band + band / 2;
        return (
          <g key={i} {...clickProps(s.row && p.onItemClick ? () => p.onItemClick!(s.row!) : undefined)}>
            <rect x={m.l + i * band + band * 0.15} y={y0} width={band * 0.7} height={h} fill={fill} rx={2} data-tone={t}>
              <title>{`${name(s.name)}: ${s.isTotal ? "" : up ? "+" : "−"}${formatCell(Math.abs(s.to - s.from), fmt, p.locale)} → ${formatCell(s.to, fmt, p.locale)}`}</title>
            </rect>
            {i < steps.length - 1 && !steps[i + 1].isTotal && (
              <line x1={m.l + i * band + band * 0.85} x2={m.l + (i + 1) * band + band * 0.15} y1={sy(s.to)} y2={sy(s.to)} stroke="var(--bq-border)" strokeDasharray="3 2" />
            )}
            <text x={cx} y={H - m.b + 14} textAnchor="end" className="bq-axis" transform={`rotate(-35 ${cx} ${H - m.b + 14})`}>
              {truncate(name(s.name), 16)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

// ── Gauge ─────────────────────────────────────────────────────────────────

export function Gauge(p: P<"gauge">) {
  const row = p.rows[0];
  if (!row) return null;
  const env = { row, params: p.params ?? {}, today: p.today ?? new Date().toISOString().slice(0, 10) };
  const { value, format } = p.spec.encode;
  const v = typeof row[value] === "number" ? (row[value] as number) : null;
  const lo = p.spec.encode.min !== undefined ? (evalExpr(p.spec.encode.min, env) ?? 0) : 0;
  const hi = evalExpr(p.spec.encode.max, env);
  const target = p.spec.encode.target !== undefined ? evalExpr(p.spec.encode.target, env) : null;
  const fmt = fmtOf(p, value, format);
  const tone = p.toneOf?.(row);
  const H = 190;
  const cx = W / 2;
  const cy = 150;
  const r = 120;
  const frac = (x: number) => (hi === null || hi <= lo ? 0 : Math.min(1, Math.max(0, (x - lo) / (hi - lo))));
  const at = (f: number, rad = r) => {
    const a = Math.PI * (1 - f);
    return `${cx + rad * Math.cos(a)},${cy - rad * Math.sin(a)}`;
  };
  const arc = (f0: number, f1: number) => `M${at(f0)} A${r},${r} 0 0 1 ${at(f1)}`;
  return (
    <div>
      <svg className="bq-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria(p)}>
        <path d={arc(0, 1)} fill="none" stroke="var(--bq-border)" strokeWidth={22} />
        {v !== null && frac(v) > 0 && <path d={arc(0, frac(v))} fill="none" stroke={tone ? TONE_FILL[tone] : p.palette[0]} strokeWidth={22} data-tone={tone} />}
        {target !== null && hi !== null && (
          <line
            x1={at(frac(target), r - 18).split(",")[0]}
            y1={at(frac(target), r - 18).split(",")[1]}
            x2={at(frac(target), r + 18).split(",")[0]}
            y2={at(frac(target), r + 18).split(",")[1]}
            stroke="var(--bq-ink, #222)"
            strokeWidth={3}
          >
            <title>{`Target: ${formatCell(target, fmt, p.locale)}`}</title>
          </line>
        )}
        <text x={cx - r} y={cy + 20} textAnchor="middle" className="bq-axis">
          {formatCell(lo, fmt, p.locale)}
        </text>
        <text x={cx + r} y={cy + 20} textAnchor="middle" className="bq-axis">
          {hi === null ? "—" : formatCell(hi, fmt, p.locale)}
        </text>
      </svg>
      <div className={`bq-kpi bq-gauge-value${toneClass(tone)}`} data-tone={tone}>
        {formatCell(v, fmt, p.locale)}
      </div>
      {p.spec.encode.label && <div className="bq-muted bq-small">{localize(p.spec.encode.label, p.locale, p.defaultLocale)}</div>}
    </div>
  );
}
