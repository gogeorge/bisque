import { useState, type ReactNode } from "react";
import type { Row } from "@bisque/ir";
import type { Spec } from "@bisque/spec";
import { localize } from "@bisque/spec";
import { formatCell } from "../format";
import { colLabel, type Col, fmtOf, isNumeric, num, PeriodChange, type RendererProps, TargetProgress, toneOf } from "./shared";
import { t } from "../i18n";

// ── KPI ───────────────────────────────────────────────────────────────────

export function Kpi(p: RendererProps<Extract<Spec, { component: "kpi" }>>) {
  const v = p.rows[0]?.[p.spec.encode.value];
  return (
    <div>
      <div className="bq-kpi">{formatCell(v, fmtOf(p, p.spec.encode.value, p.spec.encode.format), p.locale)}</div>
      {p.spec.encode.label && <div className="bq-muted bq-small">{localize(p.spec.encode.label, p.locale, p.defaultLocale)}</div>}
      {p.spec.encode.compare && p.previous && (
        <PeriodChange
          value={v}
          previous={p.previous[0]?.[p.spec.encode.value]}
          compare={p.spec.encode.compare}
          fmt={fmtOf(p, p.spec.encode.value, p.spec.encode.format)}
          locale={p.locale}
          defaultLocale={p.defaultLocale}
        />
      )}
      {p.spec.encode.target && (
        <TargetProgress value={v} target={p.spec.encode.target} fmt={fmtOf(p, p.spec.encode.value, p.spec.encode.format)} locale={p.locale} defaultLocale={p.defaultLocale} />
      )}
    </div>
  );
}

// ── Table, grid, action table ──────────────────────────────────────────────

export function Table(p: RendererProps<Extract<Spec, { component: "table" }>>) {
  return <DataTable p={p} columns={p.spec.encode.columns} totals={p.spec.encode.totals} />;
}

function DataTable({
  p,
  columns,
  rowKey,
  cell,
  lead,
  trail,
  totals,
}: {
  p: RendererProps;
  columns: Col[];
  totals?: boolean;
  rowKey?: string;
  cell?: (row: Row, c: Col) => ReactNode | undefined;
  lead?: { head: ReactNode; cell: (row: Row, i: number) => ReactNode };
  trail?: { head: ReactNode[]; cell: (row: Row, i: number) => ReactNode[] };
}) {
  // Bars are scaled to the column's largest absolute value among the rows shown.
  const peaks = new Map(columns.filter((c) => c.bar).map((c) => [c.field, Math.max(0, ...p.rows.map((r) => Math.abs(num(r[c.field]))))]));
  const sums = totals ? new Map(columns.filter((c) => isNumeric(p, c)).map((c) => [c.field, p.rows.reduce((a, r) => a + num(r[c.field]), 0)])) : undefined;
  const firstText = columns.find((c) => !isNumeric(p, c))?.field;
  const content = (row: Row, c: Col) => {
    const shown = cell?.(row, c) ?? formatCell(row[c.field], fmtOf(p, c.field, c.format), p.locale);
    const peak = peaks.get(c.field);
    const tone = toneOf(row[c.field], c.highlight);
    const width = peak ? Math.round((Math.abs(num(row[c.field])) / peak) * 100) : 0;
    return (
      <>
        {peak !== undefined && <span className="bq-cellbar" style={{ width: `${width}%` }} aria-hidden="true" />}
        <span className="bq-cell">{shown}</span>
        {tone && <span className="bq-sr"> ({t(p.locale, `tone_${tone}`)})</span>}
      </>
    );
  };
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
              className={p.onItemClick ? "bq-clickable" : undefined}
              onClick={p.onItemClick && !lead ? () => p.onItemClick!(row) : undefined}
            >
              {lead && <td>{lead.cell(row, i)}</td>}
              {columns.map((c) => {
                const tone = toneOf(row[c.field], c.highlight);
                const cls = [isNumeric(p, c) && "bq-num", tone && `bq-tone-${tone}`, c.bar && "bq-has-bar"].filter(Boolean).join(" ");
                return (
                  <td key={c.field} className={cls || undefined}>
                    {content(row, c)}
                  </td>
                );
              })}
              {trail?.cell(row, i).map((x, j) => (
                <td key={`t${j}`}>{x}</td>
              ))}
            </tr>
          ))}
        </tbody>
        {sums && p.rows.length > 0 && (
          <tfoot>
            <tr className="bq-total">
              {lead && <td />}
              {columns.map((c) => (
                <td key={c.field} className={sums.has(c.field) ? "bq-num" : undefined}>
                  {sums.has(c.field)
                    ? formatCell(Math.round(sums.get(c.field)! * 1e6) / 1e6, fmtOf(p, c.field, c.format), p.locale)
                    : c.field === firstText
                      ? t(p.locale, "total")
                      : ""}
                </td>
              ))}
              {trail?.head.map((_, i) => (
                <td key={`t${i}`} />
              ))}
            </tr>
          </tfoot>
        )}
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
