import type Stripe from "stripe";
import type { Db } from "./db";
import { isEntitled, type Plan } from "./plans";
import { randomId } from "./secrets";

/**
 * One metered unit is a hundredth of a cent ($0.0001) of model use at the
 * provider's list price. A Stripe price of $0.0001 a unit passes the cost on;
 * a higher one adds a margin. Allowances and tiers belong to the Stripe price.
 */
export const UNITS_PER_USD = 10_000;

export type BillingOptions = { stripe: Stripe; webhookSecret: string; meterEvent: string };
export class BillingError extends Error {}

type TeamRow = { id: string; name: string; stripe_customer: string | null; subscription: string | null; subscription_status: string | null; email: string };

export class Billing {
  private prices: { at: number; list: Promise<Record<string, string>> } | null = null;

  constructor(
    private readonly db: Db,
    private readonly plans: Plan[],
    private readonly o: BillingOptions,
    private readonly publicUrl: string,
    private readonly now: () => number,
  ) {}

  private async team(id: string): Promise<TeamRow> {
    const [t] = await this.db.query<TeamRow>("select t.*, u.email from teams t join users u on u.id = t.owner_id where t.id = $1", [id]);
    if (!t) throw new BillingError("No such team.");
    return t;
  }

  /** What each plan costs, read from Stripe, so the page cannot show a price Stripe will not charge. */
  priceTexts(): Promise<Record<string, string>> {
    if (this.prices && this.now() - this.prices.at < 10 * 60_000) return this.prices.list;
    const list = Promise.all(this.plans.flatMap((p) => (p.stripePrice ? [this.o.stripe.prices.retrieve(p.stripePrice).then((x) => [p.id, priceText(x)] as const)] : []))).then(
      (e) => Object.fromEntries(e),
    );
    this.prices = { at: this.now(), list };
    // A failure is not remembered.
    list.catch(() => (this.prices = null));
    return list;
  }

  private async customer(t: TeamRow): Promise<string> {
    if (t.stripe_customer) return t.stripe_customer;
    const c = await this.o.stripe.customers.create({ email: t.email, name: t.name, metadata: { team: t.id } }, { idempotencyKey: `customer-${t.id}` });
    await this.db.query("update teams set stripe_customer = $2 where id = $1", [t.id, c.id]);
    return c.id;
  }

  /** A Stripe page to pay for a plan. A team that already pays changes its plan in the portal, so it never has two subscriptions. */
  async checkout(teamId: string, planId: string): Promise<string> {
    const plan = this.plans.find((p) => p.id === planId);
    if (!plan?.stripePrice) throw new BillingError("That plan can't be bought.");
    const t = await this.team(teamId);
    const customer = await this.customer(t);
    // Ask Stripe, not our copy: a webhook may still be on its way.
    await this.sync(customer);
    const live = await this.team(teamId);
    if (live.subscription && !["canceled", "incomplete_expired"].includes(live.subscription_status ?? "")) return this.portal(teamId);
    for (const s of (await this.o.stripe.checkout.sessions.list({ customer, status: "open", limit: 100 })).data) await this.o.stripe.checkout.sessions.expire(s.id);
    const s = await this.o.stripe.checkout.sessions.create({
      mode: "subscription",
      customer,
      client_reference_id: t.id,
      line_items: [{ price: plan.stripePrice, quantity: 1 }, ...(plan.stripeMeteredPrice ? [{ price: plan.stripeMeteredPrice }] : [])],
      subscription_data: { metadata: { team: t.id } },
      success_url: `${this.publicUrl}/dashboard/billing?paid=1`,
      cancel_url: `${this.publicUrl}/dashboard/billing`,
    });
    if (!s.url) throw new BillingError("Stripe gave no payment page.");
    return s.url;
  }

  async portal(teamId: string): Promise<string> {
    const t = await this.team(teamId);
    if (!t.stripe_customer) throw new BillingError("There is nothing to manage yet. Choose a plan first.");
    return (await this.o.stripe.billingPortal.sessions.create({ customer: t.stripe_customer, return_url: `${this.publicUrl}/dashboard/billing` })).url;
  }

  /** A signed Stripe event. It only says whose subscription to read again, so repeats and late arrivals do no harm. */
  async webhook(body: string, signature: string | undefined): Promise<void> {
    let e: Stripe.Event;
    try {
      e = await this.o.stripe.webhooks.constructEventAsync(body, signature ?? "", this.o.webhookSecret);
    } catch {
      throw new BillingError("bad signature");
    }
    if (!/^(checkout\.session\.(completed|async_payment_succeeded)|customer\.subscription\.\w+|invoice\.(paid|payment_failed))$/.test(e.type)) return;
    const c = (e.data.object as { customer?: string | { id: string } | null }).customer;
    const customer = typeof c === "string" ? c : c?.id;
    if (customer) await this.sync(customer);
  }

  /** Copies the state of a customer's subscription from Stripe to its team. */
  async sync(customer: string): Promise<void> {
    await this.db.tx(async (sql) => {
      // The row lock comes before the read, so two syncs cannot store their answers in the wrong order.
      const [team] = await sql.query<{ id: string }>("select id from teams where stripe_customer = $1 for update", [customer]);
      if (!team) return;
      const subs = (await this.o.stripe.subscriptions.list({ customer, status: "all", limit: 100 })).data.sort((a, b) => b.created - a.created);
      const s = subs.find((x) => isEntitled(x.status)) ?? subs[0];
      const paying = subs.filter((x) => isEntitled(x.status)).length;
      if (paying > 1) console.error(`[billing] team ${team.id} has ${paying} live subscriptions at Stripe; cancel all but one there`);
      const items = s?.items.data ?? [];
      const plan = this.plans.find((p) => p.stripePrice && items.some((i) => i.price.id === p.stripePrice));
      if (s && isEntitled(s.status) && !plan) console.error(`[billing] team ${team.id} pays for a price that is not in BISQUE_PLANS; it gets the starting plan`);
      const metered = !!plan?.stripeMeteredPrice && items.some((i) => i.price.id === plan.stripeMeteredPrice);
      const cancels = s?.cancel_at ?? (s?.cancel_at_period_end ? (items[0]?.current_period_end ?? null) : null);
      await sql.query(`update teams set subscription = $2, subscription_status = $3, plan = $4, metered = $5, period_start = $6, period_end = $7, cancels_at = $8 where id = $1`, [
        team.id,
        s?.id ?? null,
        s?.status ?? null,
        plan?.id ?? null,
        metered,
        ms(items[0]?.current_period_start),
        ms(items[0]?.current_period_end),
        ms(cancels),
      ]);
    });
  }

  /**
   * Reports model use to the Stripe meter. Use is first gathered into a batch
   * in one transaction, then sent under the batch's id: a crash or a second
   * instance sends the same id again, which Stripe counts once. Parts of a
   * unit are carried to the next batch.
   */
  async report(only?: string): Promise<void> {
    const teams = await this.db.query<{ team_id: string }>("select distinct team_id from usage where billable and batch is null and ($1::text is null or team_id = $1)", [
      only ?? null,
    ]);
    for (const { team_id } of teams)
      await this.db.tx(async (sql) => {
        const [t] = await sql.query<{ stripe_customer: string | null; meter_carry: number }>("select stripe_customer, meter_carry from teams where id = $1 for update", [team_id]);
        if (!t?.stripe_customer) return;
        const id = randomId("mb");
        const rows = await sql.query<{ cost_usd: number | null }>("update usage set batch = $2 where team_id = $1 and billable and batch is null returning cost_usd", [
          team_id,
          id,
        ]);
        // Rounded first, so 0.1 + 0.2 style leftovers never lose a unit.
        const exact = Math.round((rows.reduce((n, r) => n + (r.cost_usd ?? 0), 0) * UNITS_PER_USD + t.meter_carry) * 1e6) / 1e6;
        const units = Math.floor(exact);
        await sql.query("update teams set meter_carry = $2 where id = $1", [team_id, exact - units]);
        if (units > 0)
          await sql.query("insert into meter_batches (id, team_id, customer, units, at) values ($1, $2, $3, $4, $5)", [id, team_id, t.stripe_customer, units, this.now()]);
      });
    const failed: unknown[] = [];
    for (const b of await this.db.query<{ id: string; customer: string; units: number; at: number }>(
      "select id, customer, units, at from meter_batches where sent_at is null and ($1::text is null or team_id = $1) order by at",
      [only ?? null],
    )) {
      try {
        await this.o.stripe.billing.meterEvents.create({
          event_name: this.o.meterEvent,
          identifier: b.id,
          timestamp: Math.floor(b.at / 1000),
          payload: { stripe_customer_id: b.customer, value: String(b.units) },
        });
        await this.db.query("update meter_batches set sent_at = $2 where id = $1", [b.id, this.now()]);
      } catch (e) {
        failed.push(e);
      }
    }
    if (failed.length)
      throw new BillingError(`${failed.length} usage reports did not reach Stripe and will be sent again: ${failed[0] instanceof Error ? failed[0].message : failed[0]}`);
  }

  /** Before a team is deleted: bill what it used, then end the subscription, so nobody keeps paying for a deleted account. */
  async close(teamId: string): Promise<void> {
    const t = await this.team(teamId);
    if (!t.stripe_customer) return;
    await this.report(teamId);
    for (const s of (await this.o.stripe.checkout.sessions.list({ customer: t.stripe_customer, status: "open", limit: 100 })).data)
      await this.o.stripe.checkout.sessions.expire(s.id);
    for (const s of (await this.o.stripe.subscriptions.list({ customer: t.stripe_customer, status: "all", limit: 100 })).data)
      if (!["canceled", "incomplete_expired"].includes(s.status)) await this.o.stripe.subscriptions.cancel(s.id, { invoice_now: true, prorate: false });
  }
}

const ms = (seconds: number | null | undefined) => (seconds ? seconds * 1000 : null);

function priceText(p: Stripe.Price): string {
  const every = p.recurring ? (p.recurring.interval_count === 1 ? ` a ${p.recurring.interval}` : ` every ${p.recurring.interval_count} ${p.recurring.interval}s`) : "";
  if (p.unit_amount === null) return `See the price at checkout${every ? `, billed${every}` : ""}`;
  const f = new Intl.NumberFormat("en", { style: "currency", currency: p.currency, minimumFractionDigits: 0 });
  // Stripe amounts are in the currency's smallest unit, which is not always a hundredth.
  const digits = new Intl.NumberFormat("en", { style: "currency", currency: p.currency }).resolvedOptions().maximumFractionDigits ?? 2;
  return `${f.format(p.unit_amount / 10 ** digits)}${every}`;
}
