import type { Context } from "hono";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createConductorApp, type ModelProvider } from "@bisquejs/conductor";
import { createApi } from "./api";
import { Billing, BillingError, type BillingOptions } from "./billing";
import { admission, dbLimiter, dbProposals, dbRegistry, dbUsage, modelChoice, monthUsage } from "./conductor";
import type { Db } from "./db";
import type { Mailer } from "./mail";
import type { Plan } from "./plans";
import { vault } from "./secrets";

export type ServiceOptions = {
  db: Db;
  masterKey: string;
  mailer: Mailer;
  plans: Plan[];
  /** Without it, teams stay on the plan that has no price. */
  stripe?: BillingOptions;
  publicUrl: string;
  /** Makes the provider for a model id. The service pays for these calls. */
  model: (id: string) => ModelProvider;
  clientIp?: (c: Context) => string;
  now?: () => number;
};

/** The whole service: the dashboard's API, the conductor every app shares, and the Stripe webhook. */
export function createService(o: ServiceOptions) {
  const now = o.now ?? Date.now;
  const { db, plans } = o;
  if (!o.stripe && plans.some((p) => p.stripePrice)) throw new Error("some plans have a Stripe price, but Stripe is not set up");
  const billing = o.stripe ? new Billing(db, plans, o.stripe, o.publicUrl, now) : null;
  const keys = vault(o.masterKey);
  const choose = modelChoice(db, plans, o.model);
  const conductor = createConductorApp({
    registry: dbRegistry(db, keys, now),
    model: o.model(plans[0].models[0]),
    modelFor: choose,
    usage: dbUsage(db, plans),
    limiter: dbLimiter(db),
    proposals: dbProposals(db),
    admit: admission(db, plans, now),
    now,
  });

  const app = new Hono();
  app.use("*", async (c, next) => {
    await next();
    c.header("x-content-type-options", "nosniff");
    c.header("referrer-policy", "strict-origin-when-cross-origin");
    c.header("content-security-policy", "frame-ancestors 'self'");
  });
  app.use("/api/*", bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.json({ ok: false, errors: { form: "That's too large." } }, 413) }));
  // Before the API: Stripe signs its requests and sends no Origin.
  app.post("/api/stripe/webhook", async (c) => {
    if (!billing) return c.notFound();
    try {
      await billing.webhook(await c.req.text(), c.req.header("stripe-signature"));
      return c.json({ received: true });
    } catch (e) {
      if (e instanceof BillingError) return c.json({ error: e.message }, 400);
      // Any other failure is ours: Stripe sends the event again.
      console.error("[billing]", e);
      return c.json({ error: "try again" }, 500);
    }
  });
  app.route("/api", createApi({ db, vault: keys, mailer: o.mailer, plans, billing, publicUrl: o.publicUrl, clientIp: o.clientIp ?? (() => "unknown"), now }));
  app.route("/", conductor);

  /** Hourly work. Safe to run in every instance: each step claims its rows or can be repeated. */
  async function housekeeping() {
    for (const t of ["sessions", "links", "invites", "proposals", "counters"]) await db.query(`delete from ${t} where expires < $1`, [now()]);
    // Mail first: while Stripe is unreachable, report() throws, and the summary would be skipped all Monday.
    await weekly();
    await billing?.report();
  }

  /** On Mondays, last week's use to those who asked for it, once each. */
  async function weekly() {
    const d = new Date(now());
    if (d.getUTCDay() !== 1) return;
    const today = d.toISOString().slice(0, 10);
    const due = await db.query<{ id: string; email: string; name: string }>(
      "update users set weekly_sent = $1 where weekly_sent <> $1 and email_verified and notifications->>'weeklyUsage' = 'true' returning id, email, name",
      [today],
    );
    const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    for (const u of due) {
      const rows = await db.query<{ app: string; requests: number; tokens: number; limited: number }>(
        `select g.app, count(*) filter (where g.kind = 'model_call' and g.call_type <> 'repair')::int as requests, coalesce(sum(g.tokens), 0) as tokens, count(*) filter (where g.kind = 'limited')::int as limited
         from usage g where g.at >= $2 and g.at < $3 and g.team_id in (select id from teams where owner_id = $1 union select team_id from members where user_id = $1) group by g.app order by g.app`,
        [u.id, midnight - 7 * 86_400_000, midnight],
      );
      const lines = rows.map((r) => `${r.app}: ${r.requests} requests, ${r.tokens.toLocaleString("en")} tokens, ${r.limited} stopped by a limit`);
      await o.mailer
        .send({
          to: u.email,
          subject: "Your apps last week",
          text: `Hello ${u.name},\n\n${lines.join("\n") || "Nobody used the assistant in your apps last week."}\n\nYou can turn this message off in your account settings: ${o.publicUrl}/dashboard/account\n`,
        })
        .catch((e) => console.error("[mail]", e));
    }
  }

  return { app, billing, housekeeping, monthUsage: (team: string) => monthUsage(db, team, now()) };
}
