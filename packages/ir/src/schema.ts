import { z } from "zod";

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

export const Cond = z.union([
  z.tuple([z.string(), z.enum([...COMPARE_OPS, ...SET_OPS, MATCH_OP]), Value]),
  z.tuple([z.string(), z.enum(NULL_OPS)]),
]);

export const Join = z.object({ on: z.string(), to: z.string() }).strict();

export const AGGREGATES = ["sum", "avg", "min", "max", "count", "countDistinct"] as const;
export type Aggregate = (typeof AGGREGATES)[number];

const measure = <K extends Aggregate>(k: K) => z.object({ [k]: z.string(), as: z.string() } as { [P in K]: z.ZodString } & { as: z.ZodString }).strict();
export const Measure = z.union([measure("sum"), measure("avg"), measure("min"), measure("max"), measure("count"), measure("countDistinct")]);

export const OrderKey = z.tuple([z.string(), z.enum(["asc", "desc"])]);

export const IRSchema = z
  .object({
    scan: z.string(),
    join: z.array(Join).max(6).optional(),
    where: z.array(Cond).max(20).optional(),
    groupBy: z.array(z.string()).max(4).optional(),
    measures: z.array(Measure).max(8).optional(),
    select: z.array(z.string()).max(24).optional(),
    orderBy: z.array(OrderKey).max(4).optional(),
    limit: z.number().int(),
  })
  .strict();

export type IR = z.infer<typeof IRSchema>;
export type IRCond = z.infer<typeof Cond>;
export type IRValue = z.infer<typeof Value>;
export type IRScalar = z.infer<typeof Scalar>;
export type IRMeasure = z.infer<typeof Measure>;

export function measureOf(m: IRMeasure): { agg: Aggregate; field: string; as: string } {
  const agg = AGGREGATES.find((a) => a in m)!;
  return { agg, field: (m as Record<string, string>)[agg], as: m.as };
}

export type Row = Record<string, unknown>;
