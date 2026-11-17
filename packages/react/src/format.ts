import type { Column } from "@bisque/ir";

export type Fmt = "number" | "money" | "percent" | "date" | "month" | "text";

const MONTH = /^\d{4}-\d{2}(-01)?$/;
/** A date, or an ISO date-time whose date part is shown (2026-06-10T09:00:00Z). */
const DATE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

export function inferFormat(col: Column | undefined): Fmt {
  if (!col) return "text";
  // A metric's own format is the host's word on how to show it.
  if (col.type === "number" && col.metric?.format && !col.metric.part) return col.metric.format;
  if (col.type === "number" && col.unit === "%") return "percent";
  if (col.type === "number") return col.unit && /ron|eur|usd|money|price/i.test(col.unit) ? "money" : "number";
  // A month or quarter bucket names a period, not a day: "Jul 2026".
  if (col.type === "date" && (col.unit === "month" || col.unit === "quarter")) return "month";
  if (col.type === "date" || col.type === "datetime") return "date";
  if (col.source?.field === "month") return "month";
  return "text";
}

export function formatCell(v: unknown, fmt: Fmt, locale: string): string {
  if (v == null || v === "") return "—";
  switch (fmt) {
    case "number":
    case "money": {
      const n = Number(v);
      if (!Number.isFinite(n)) return String(v);
      return n.toLocaleString(locale, { maximumFractionDigits: fmt === "money" ? (Math.abs(n) >= 1000 ? 0 : 2) : Math.abs(n) >= 100 ? 0 : 2 });
    }
    case "percent": {
      const n = Number(v);
      return Number.isFinite(n) ? `${n.toLocaleString(locale, { maximumFractionDigits: 1 })}%` : String(v);
    }
    case "month":
      return typeof v === "string" && MONTH.test(v)
        ? new Date(`${v.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString(locale, { month: "short", year: "numeric", timeZone: "UTC" })
        : String(v);
    case "date":
      if (typeof v !== "string" || !DATE.test(v)) return String(v);
      // Day and month; the year too when it is not this year, so an old deadline does not look recent.
      return new Date(`${v.slice(0, 10)}T00:00:00Z`).toLocaleDateString(locale, {
        day: "numeric",
        month: "short",
        ...(v.slice(0, 4) === String(new Date().getUTCFullYear()) ? {} : { year: "numeric" }),
        timeZone: "UTC",
      });
    default:
      return String(v);
  }
}

/** Compact number for chart labels: 412,880 → 413k. */
export function compact(n: number, locale: string): string {
  return n.toLocaleString(locale, { notation: "compact", maximumFractionDigits: 1 });
}
