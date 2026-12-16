import { z } from "zod";

/**
 * The query algebra Q (§4.4) as JSON:
 *   scan(r) | σ_φ(q) | π_f(q) | q ⋈_{f→r'} scan(r') | γ_{g; agg}(q) | τ_f(q) | λ_n(q)
 * Deliberately weaker than SQL: joins follow declared refs only, φ is a
 * bounded tree of comparisons (AND at the top, `any`/`all` groups at most
 * three deep), and the limit is mandatory.
 */
export const Literal = z.union([z.string().max(200), z.number(), z.boolean(), z.null()]);
/**
 * A param's value. `part` reads one end of a date range ("from" or "to").
 * `optional: true` drops the whole condition while the param is empty (no
 * search text, nothing picked, an open end of a range) instead of comparing
 * with null: that is how filters the user can clear are written.
 */
export const ParamRef = z.object({ param: z.string(), part: z.enum(["from", "to"]).optional(), optional: z.boolean().optional() }).strict();
/** A date relative to today, in days: `{ today: 30 }` is 30 days from now. */
export const TodayRef = z.object({ today: z.number().int().min(-3660).max(3660) }).strict();
export const Scalar = z.union([Literal, ParamRef, TodayRef]);
export const Value = z.union([Scalar, z.array(Scalar).max(200)]);

export const COMPARE_OPS = ["=", "!=", "<", "<=", ">", ">="] as const;
export const SET_OPS = ["in", "notIn"] as const;
/** Symbolic name filter, resolved locally against host values (issue I2). */
export const MATCH_OP = "match" as const;
export const NULL_OPS = ["isNull", "notNull"] as const;
/** Text containment, case-insensitive: `["customers.name", "contains", {"param": "q", "optional": true}]`. */
export const TEXT_OPS = ["contains", "notContains"] as const;

/** One comparison: `[field, op, value]` or `[field, "isNull" | "notNull"]`. */
export const Cond = z.union([z.tuple([z.string(), z.enum([...COMPARE_OPS, ...SET_OPS, ...TEXT_OPS, MATCH_OP]), Value]), z.tuple([z.string(), z.enum(NULL_OPS)])]);

/**
 * A condition: a comparison, or a group of conditions where any one (`any`,
 * OR) or every one (`all`, AND) must hold. A list of conditions means all of
 * them. Groups nest at most `COND_MAX_DEPTH` deep, `COND_MAX_LEAVES` comparisons in all.
 */
export type IRCondition = z.infer<typeof Cond> | { any: IRCondition[] } | { all: IRCondition[] };
export const Condition: z.ZodType<IRCondition> = z.lazy(() =>
  z.union([Cond, z.object({ any: z.array(Condition).min(1).max(12) }).strict(), z.object({ all: z.array(Condition).min(1).max(12) }).strict()]),
);
export const COND_MAX_DEPTH = 3;
export const COND_MAX_LEAVES = 40;

export const Join = z.object({ on: z.string(), to: z.string() }).strict();

/** `percentile` takes `p` (0–1; 0.5 is the median); `stddev` is the sample standard deviation. */
export const AGGREGATES = ["sum", "avg", "min", "max", "count", "countDistinct", "percentile", "stddev"] as const;
export type Aggregate = (typeof AGGREGATES)[number];

/**
 * A measure can carry its own filter: `{ sum: "amount", as: "revenue", where: [["type", "=", "income"]] }`
 * aggregates only the rows that match (SQL `FILTER (WHERE …)`), so one
 * grouped query can put income and expenses side by side.
 */
export const MeasureWhere = z.array(Condition).max(6);
const measure = <K extends Aggregate>(k: K) =>
  z
    .object({ [k]: z.string(), as: z.string(), where: MeasureWhere.optional() } as { [P in K]: z.ZodString } & { as: z.ZodString; where: z.ZodOptional<typeof MeasureWhere> })
    .strict();
export const Measure = z.union([
  measure("sum"),
  measure("avg"),
  measure("min"),
  measure("max"),
  measure("count"),
  measure("countDistinct"),
  z.object({ percentile: z.string(), p: z.number().min(0).max(1), as: z.string(), where: MeasureWhere.optional() }).strict(),
  measure("stddev"),
]);

/**
 * Calendar periods a date field can be grouped by. The output value is the
 * period's first day as YYYY-MM-DD (weeks start on Monday), so it still sorts
 * and formats as a date.
 */
export const BUCKETS = ["day", "week", "month", "quarter", "year"] as const;
export type Bucket = (typeof BUCKETS)[number];

export const OrderKey = z.tuple([z.string(), z.enum(["asc", "desc"])]);

export const IRSchema = z
  .object({
    scan: z.string(),
    join: z.array(Join).max(6).optional(),
    where: z.array(Condition).max(20).optional(),
    groupBy: z.array(z.string()).max(4).optional(),
    measures: z.array(Measure).max(8).optional(),
    select: z.array(z.string()).max(24).optional(),
    /** Field (as written in groupBy or select) → calendar period: `{ "issued_on": "month" }`. */
    bucket: z.record(z.string(), z.enum(BUCKETS)).optional(),
    /** Conditions on output columns, after grouping (SQL HAVING): "customers who owe more than 5,000". */
    having: z.array(Condition).max(8).optional(),
    orderBy: z.array(OrderKey).max(4).optional(),
    limit: z.number().int(),
  })
  .strict();

export type IR = z.infer<typeof IRSchema>;
/** One comparison (a leaf of a condition tree). */
export type IRCond = z.infer<typeof Cond>;
export type IRValue = z.infer<typeof Value>;
export type IRScalar = z.infer<typeof Scalar>;
export type IRMeasure = z.infer<typeof Measure>;

export function measureOf(m: IRMeasure): { agg: Aggregate; field: string; as: string; where?: IRCondition[]; p?: number } {
  const agg = AGGREGATES.find((a) => a in m)!;
  return {
    agg,
    field: (m as unknown as Record<string, string>)[agg],
    as: m.as,
    ...(m.where?.length ? { where: m.where } : {}),
    ...("p" in m ? { p: m.p } : {}),
  };
}

export const isLeaf = (c: IRCondition): c is IRCond => Array.isArray(c);

/** Every comparison in a list of conditions, in order. */
export function condLeaves(conds: readonly IRCondition[] | undefined): IRCond[] {
  const out: IRCond[] = [];
  const walk = (c: IRCondition) => {
    if (isLeaf(c)) out.push(c);
    else for (const x of "any" in c ? c.any : c.all) walk(x);
  };
  for (const c of conds ?? []) walk(c);
  return out;
}

/** The same tree with each comparison replaced. */
export function mapLeaves(conds: readonly IRCondition[], f: (c: IRCond) => IRCondition): IRCondition[] {
  const walk = (c: IRCondition): IRCondition => (isLeaf(c) ? f(c) : "any" in c ? { any: c.any.map(walk) } : { all: c.all.map(walk) });
  return conds.map(walk);
}

/** The first day of the period `iso` falls in, as YYYY-MM-DD. Null for anything that is not a date. */
export function bucketDate(iso: unknown, period: Bucket): string | null {
  if (typeof iso !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return null;
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getUTCFullYear();
  const mo = d.getUTCMonth();
  const pad = (n: number) => String(n).padStart(2, "0");
  switch (period) {
    case "day":
      return iso.slice(0, 10);
    case "week": {
      // ISO weeks start on Monday, as Postgres date_trunc('week') does.
      d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
      return d.toISOString().slice(0, 10);
    }
    case "month":
      return `${y}-${pad(mo + 1)}-01`;
    case "quarter":
      return `${y}-${pad(mo - (mo % 3) + 1)}-01`;
    case "year":
      return `${y}-01-01`;
  }
}

export type Row = Record<string, unknown>;
