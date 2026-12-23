import { z } from "zod";
import { MODEL_OPTIONS } from "@bisquejs/core";

const Limit = z.number().int().positive().nullable();

const PlanSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9_-]{1,40}$/),
    name: z.string().min(1).max(60),
    describe: z.string().max(300).optional(),
    /** The Stripe price for the plan itself. The one plan without it is what a team has before it pays. */
    stripePrice: z.string().startsWith("price_").optional(),
    /** A metered Stripe price, for model use charged on top. */
    stripeMeteredPrice: z.string().startsWith("price_").optional(),
    /** null means no limit. */
    limits: z.object({ apps: Limit, seats: Limit, requestsPerMonth: Limit, modelUsdPerMonth: z.number().positive().nullable() }).strict(),
    /** Model ids or short names the plan may use. Omit for all of them. */
    models: z.array(z.string()).min(1).optional(),
  })
  .strict();

export type Plan = Omit<z.infer<typeof PlanSchema>, "models"> & { models: string[] };

/** The operator's plans, from configuration: this code knows no prices and invents none. */
export function parsePlans(json: unknown): Plan[] {
  const plans = z
    .array(PlanSchema)
    .min(1)
    .parse(json)
    .map((p) => ({
      ...p,
      models: (p.models ?? MODEL_OPTIONS.map((o) => o.id)).map((name) => {
        // Only models with a known price, or what they cost could not be billed or capped.
        const o = MODEL_OPTIONS.find((x) => x.id === name || x.alias === name);
        if (!o) throw new Error(`plan ${p.id}: "${name}" is not one of ${MODEL_OPTIONS.map((x) => x.alias).join(", ")}`);
        return o.id as string;
      }),
    }));
  if (new Set(plans.map((p) => p.id)).size !== plans.length) throw new Error("two plans have the same id");
  if (plans.filter((p) => !p.stripePrice).length > 1) throw new Error("only one plan can be without a stripePrice: the one teams start on");
  if (plans.some((p) => p.stripeMeteredPrice && !p.stripePrice)) throw new Error("a plan with a stripeMeteredPrice needs a stripePrice too");
  const prices = plans.flatMap((p) => p.stripePrice ?? []);
  if (new Set(prices).size !== prices.length) throw new Error("two plans have the same stripePrice");
  return plans;
}

/** Stripe states in which the team has what it pays for. `past_due` keeps it while Stripe retries the card. */
const ENTITLED = ["active", "trialing", "past_due"];

export type TeamBilling = { plan: string | null; subscription_status: string | null };

export function planOf(plans: Plan[], team: TeamBilling): Plan | null {
  const paid = team.plan && ENTITLED.includes(team.subscription_status ?? "") ? plans.find((p) => p.id === team.plan) : undefined;
  return paid ?? plans.find((p) => !p.stripePrice) ?? null;
}
export const isEntitled = (status: string | null) => ENTITLED.includes(status ?? "");

/** Calendar months in UTC, the same for every team, so a plan change never resets a count. */
export const monthStart = (now: number) => {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
};
