import { problem, type Problem } from "@bisque/core";
import type { ContractManifest, FieldDescriptor } from "@bisque/contract";
import { addDaysIso } from "./execute";
import { COMPARE_OPS, SET_OPS, type BucketUnit, type IR, type IRCond, type IRScalar, type IRValue } from "./schema";
import { resolveField } from "./validate";

/**
 * "Compared with last month" for a headline number. The number's own query
 * picks its period with a filter on one date field (`month = {param}`,
 * `date >= {today: -30}`); the previous period is the same query with each
 * of that field's filter values moved back one unit. It is a second,
 * ordinary query: same reads, same validation, same executor.
 */

const SHIFTABLE_OPS: readonly string[] = [...COMPARE_OPS, ...SET_OPS];

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/**
 * A date string moved by `n` units: `YYYY-MM-DD` (a time after it is kept),
 * `YYYY-MM` for months, quarters and years, `YYYY` for years. Month moves keep
 * the day, clamped to the target month, and the last day of a month stays the
 * last day ("up to 30 November" becomes "up to 31 October"). Anything else: null.
 */
export function shiftDate(v: unknown, by: BucketUnit, n: number): string | null {
  if (typeof v !== "string") return null;
  const full = /^(\d{4})-(\d{2})-(\d{2})(T.*)?$/.exec(v);
  if (full) {
    const [y, m, d] = [Number(full[1]), Number(full[2]), Number(full[3])];
    if (m < 1 || m > 12 || d < 1 || d > daysIn(y, m)) return null;
    const rest = full[4] ?? "";
    if (by === "day" || by === "week") return `${addDaysIso(v.slice(0, 10), by === "day" ? n : 7 * n)}${rest}`;
    const months = n * (by === "month" ? 1 : by === "quarter" ? 3 : 12);
    const idx = y * 12 + (m - 1) + months;
    const [ty, tm] = [Math.floor(idx / 12), (idx % 12) + 1];
    const last = d === daysIn(y, m);
    const td = last ? daysIn(ty, tm) : Math.min(d, daysIn(ty, tm));
    return `${pad(ty, 4)}-${pad(tm)}-${pad(td)}${rest}`;
  }
  const month = /^(\d{4})-(\d{2})$/.exec(v);
  if (month) {
    if (by === "day" || by === "week") return null;
    const idx = Number(month[1]) * 12 + (Number(month[2]) - 1) + n * (by === "month" ? 1 : by === "quarter" ? 3 : 12);
    return `${pad(Math.floor(idx / 12), 4)}-${pad((idx % 12) + 1)}`;
  }
  if (/^\d{4}$/.test(v)) return by === "year" ? pad(Number(v) + n, 4) : null;
  return null;
}

/** The query's filters that pick the period: comparisons and lists on `field`. */
function periodConds(ir: IR, field: string): IRCond[] {
  return (ir.where ?? []).filter((c) => c[0] === field && SHIFTABLE_OPS.includes(c[1]));
}

/**
 * Whether `field` can carry a comparison with the previous period in this
 * query: a date (or a text field holding dates) that the query filters on.
 */
export function periodProblems(ir: IR, field: string, m: ContractManifest, path = "field"): Problem[] {
  const buckets = new Map<string, FieldDescriptor>((ir.bucket ?? []).map((b) => [b.as, { type: "date", nullable: true }] as const));
  const scope = { scan: ir.scan, resources: new Set([ir.scan, ...(ir.join ?? []).map((j) => j.to)]), buckets };
  const f = resolveField(m, scope, field);
  if (typeof f === "string") return [problem(path, "unknown_field", f)];
  if (f.desc.type !== "date" && f.desc.type !== "datetime" && f.desc.type !== "string")
    return [problem(path, "type", `${field} is ${f.desc.type}; the previous period is found by moving a date back`)];
  if (!periodConds(ir, field).length)
    return [
      problem(
        path,
        "encode",
        `the query has no filter on ${field} to move back; compare needs one that picks the period, such as ["${field}", "=", { "param": "month" }] or ["${field}", ">=", { "today": -30 }]`,
      ),
    ];
  return [];
}

/**
 * The same query one period earlier: every filter value on `field` resolved
 * (params, `{today}`) and moved back by one `by`. Null when a value is not a
 * date it can move, so the caller shows no comparison rather than a wrong one.
 */
export function previousPeriod(ir: IR, field: string, by: BucketUnit, opts: { params?: Record<string, unknown>; today?: string } = {}): IR | null {
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const resolve = (s: IRScalar): unknown => {
    if (s && typeof s === "object" && "param" in s) return opts.params && Object.hasOwn(opts.params, s.param) ? opts.params[s.param] : undefined;
    if (s && typeof s === "object" && "today" in s) return addDaysIso(today, s.today);
    return s;
  };
  let moved = 0;
  let failed = false;
  const where = (ir.where ?? []).map((c): IRCond => {
    if (c.length !== 3 || c[0] !== field || !SHIFTABLE_OPS.includes(c[1])) return c;
    const shift = (s: IRScalar) => {
      const out = shiftDate(resolve(s), by, -1);
      if (out === null) failed = true;
      return out ?? "";
    };
    moved++;
    const [f, op, v] = c as [string, (typeof COMPARE_OPS)[number] | (typeof SET_OPS)[number], IRValue];
    return [f, op, Array.isArray(v) ? v.map(shift) : shift(v)];
  });
  if (failed || !moved) return null;
  return { ...structuredClone(ir), where };
}
