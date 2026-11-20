import { useMemo } from "react";
import type { Row } from "@bisque/ir";
import type { Spec } from "@bisque/spec";
import { localize } from "@bisque/spec";
import { compact, formatCell } from "../format";
import { clickProps, fmtOf, label, num, OTHER, type RendererProps, truncate, useChartWidth } from "./shared";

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

  // Drawn at the container's width (360 to 680), so text stays 12px on a phone.
  const [box, width] = useChartWidth(360);
  if (!model.links.length) return null;
  const W = width,
    gap = 6,
    nodeW = 10,
    // Room for a name and its compact total at 12px on each side, so labels stay inside the drawing.
    labelW = Math.round(Math.max(110, Math.min(168, W * 0.25)));
  const chars = Math.max(8, Math.min(18, Math.floor((labelW - 46) / 6.6)));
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
    <div ref={box}>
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
                {truncate(s, chars)} <tspan className="bq-axis">{compact(model.sTot.get(s)!, p.locale)}</tspan>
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
                {truncate(t, chars)} <tspan className="bq-axis">{compact(model.tTot.get(t)!, p.locale)}</tspan>
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
