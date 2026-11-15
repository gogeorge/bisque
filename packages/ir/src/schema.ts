import { z } from "zod";
import { Compute } from "./compute";

/**
 * The query algebra Q (§4.4) as JSON:
 *   scan(r) | σ_φ(q) | π_f(q) | q ⋈_{f→r'} scan(r') | γ_{g; agg}(q) | τ_f(q) | λ_n(q)
 * Deliberately weaker than SQL: joins follow declared refs only, φ is a
 * conjunction, and the limit is mandatory.
 */
export const Literal = z.union([z.string().max(200), z.number(), z.boolean(), z.null()]);
export const ParamRef = z.object({ param: z.string() }).strict();
/** A date relative to today, in days: `{ today: 30 }` is 30 days from now. */
export const TodayRef = z.object({ today: z.number().int().min(-3660).max(3660) }).strict();
export const Scalar = z.union([Literal, ParamRef, TodayRef]);
export const Value = z.union([Scalar, z.array(Scalar).max(200)]);

export const COMPARE_OPS = ["=", "!=", "<", "<=", ">", ">="] as const;
export const SET_OPS = ["in", "notIn"] as const;
/** Symbolic name filter, resolved locally against host values (issue I2). */
export const MATCH_OP = "match" as const;
export const NULL_OPS = ["isNull", "notNull"] as const;

export const Cond = z.union([z.tuple([z.string(), z.enum([...COMPARE_OPS, ...SET_OPS, MATCH_OP]), Value]), z.tuple([z.string(), z.enum(NULL_OPS)])]);

export const Join = z.object({ on: z.string(), to: z.string() }).strict();

export const AGGREGATES = ["sum", "avg", "min", "max", "count", "countDistinct"] as const;
export type Aggregate = (typeof AGGREGATES)[number];

const measure = <K extends Aggregate>(k: K) => z.object({ [k]: z.string(), as: z.string() } as { [P in K]: z.ZodString } & { as: z.ZodString }).strict();
export const Measure = z.union([measure("sum"), measure("avg"), measure("min"), measure("max"), measure("count"), measure("countDistinct")]);

export const OrderKey = z.tuple([z.string(), z.enum(["asc", "desc"])]);

/**
 * A date field rounded down to the start of its day, ISO week (Monday),
 * month, quarter or year, as a new column named `as`: "sales per month"
 * from a delivery date. Values are `YYYY-MM-DD` strings in every executor.
 */
export const BUCKETS = ["day", "week", "month", "quarter", "year"] as const;
export type BucketUnit = (typeof BUCKETS)[number];
export const Bucket = z
  .object({
    field: z.string(),
    by: z.enum(BUCKETS),
    as: z
      .string()
      .regex(/^[a-z_][a-z0-9_]*$/i)
      .max(40),
  })
  .strict();

export const IRSchema = z
  .object({
    scan: z.string(),
    join: z.array(Join).max(6).optional(),
    bucket: z.array(Bucket).max(3).optional(),
    where: z.array(Cond).max(20).optional(),
    groupBy: z.array(z.string()).max(4).optional(),
    measures: z.array(Measure).max(8).optional(),
    select: z.array(z.string()).max(24).optional(),
    orderBy: z.array(OrderKey).max(4).optional(),
    /** Calculated columns over the rows returned: ratio, share, running total, change, % change. */
    compute: z.array(Compute).max(6).optional(),
    limit: z.number().int(),
  })
  .strict();

export type IR = z.infer<typeof IRSchema>;
export type IRCond = z.infer<typeof Cond>;
export type IRValue = z.infer<typeof Value>;
export type IRScalar = z.infer<typeof Scalar>;
export type IRMeasure = z.infer<typeof Measure>;
export type IRBucket = z.infer<typeof Bucket>;

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * The start of the bucket a date falls in, as YYYY-MM-DD, read in UTC: a
 * plain date as written, a date-time at its UTC instant. Not a date: null.
 */
export function bucketDate(v: unknown, by: BucketUnit): string | null {
  if (v == null || v === "") return null;
  const s = String(v);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00Z`) : new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  let [y, m, day] = [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
  if (by === "week") {
    const back = (d.getUTCDay() + 6) % 7;
    const monday = new Date(Date.UTC(y, m - 1, day - back));
    [y, m, day] = [monday.getUTCFullYear(), monday.getUTCMonth() + 1, monday.getUTCDate()];
  } else if (by === "month") day = 1;
  else if (by === "quarter") [m, day] = [Math.floor((m - 1) / 3) * 3 + 1, 1];
  else if (by === "year") [m, day] = [1, 1];
  return `${String(y).padStart(4, "0")}-${pad(m)}-${pad(day)}`;
}

export function measureOf(m: IRMeasure): { agg: Aggregate; field: string; as: string } {
  const agg = AGGREGATES.find((a) => a in m)!;
  return { agg, field: (m as Record<string, string>)[agg], as: m.as };
}

export type Row = Record<string, unknown>;
