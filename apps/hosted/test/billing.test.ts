import { describe, expect, it } from "vitest";
import { UNITS_PER_USD } from "../src/billing";
import { live, setup, subscribe } from "./setup";

describe("billing", () => {
  it("shows Stripe's own prices, takes a payment, and opens the plan", async () => {
    const x = await setup();
    const ana = await x.person("Ana");
    expect((await ana("/billing/plans")).value).toMatchObject([
      { id: "start", paid: false, price: null },
      { id: "team", paid: true, price: "$49 a month", metered: true },
    ]);
    expect((await ana("/billing/portal", {})).errors.form).toMatch(/nothing to manage/);
    // A second checkout closes the first, so two open tabs cannot both be paid.
    const first = (await ana("/billing/checkout", { plan: "team" })).value as string;
    await subscribe(x, ana);
    await expect(x.stripe.pay(first.split("/").at(-1)!)).rejects.toThrow(/not open/);
    const billing = (await ana("/state")).state.hosted.billing;
    expect(billing).toMatchObject({ plan: { id: "team" }, status: "active", customer: true, renewsAt: "2027-01-09T09:00:00.000Z" });
    // A team that pays goes to the portal, not to a second subscription.
    expect((await ana("/billing/checkout", { plan: "team" })).value).toMatch(/\/portal\//);
    expect(x.stripe.customers.size).toBe(1);
  });

  it("ignores events Stripe did not sign", async () => {
    const x = await setup();
    const ana = await x.person("Ana");
    await ana("/billing/checkout", { plan: "team" });
    const r = await x.service.app.request("/api/stripe/webhook", {
      method: "POST",
      headers: { "stripe-signature": "t=1,v1=00" },
      body: JSON.stringify({ type: "customer.subscription.updated", data: { object: { customer: [...x.stripe.customers.keys()][0] } } }),
    });
    expect(r.status).toBe(400);
  });

  it("follows the subscription: past due keeps the plan, canceled ends it, and events in any order agree", async () => {
    const x = await setup();
    const ana = await x.person("Ana");
    await subscribe(x, ana);
    const [sub] = x.stripe.subs.keys();
    const plan = async () => (await ana("/state")).state.hosted.billing.plan?.id;
    await x.stripe.change(sub, { status: "past_due" });
    expect(await plan()).toBe("team");
    await x.stripe.change(sub, { cancel_at_period_end: true, status: "active" });
    expect((await ana("/state")).state.hosted.billing.cancelsAt).toBe("2027-01-09T09:00:00.000Z");
    await x.stripe.change(sub, { status: "canceled" });
    expect(await plan()).toBe("start");
    // An old "updated" event arrives late: what counts is what Stripe says now.
    await x.stripe.send("customer.subscription.updated", { ...x.stripe.subs.get(sub), status: "active" });
    expect(await plan()).toBe("start");
  });

  it("reports model use to the meter once, through failures, and carries parts of a unit", async () => {
    const x = await setup();
    const ana = await x.person("Ana");
    const ask = await live(x, ana);
    await ask(); // before the plan: never charged
    await subscribe(x, ana);
    await ask();
    await ask();
    // The paid plan includes the app's chosen model again. 50k in and 10k out: Haiku $0.005 + $0.005.
    expect(new Set(x.models)).toEqual(new Set(["claude-haiku-5-5"]));
    x.stripe.setDown(true);
    await expect(x.service.billing!.report()).rejects.toThrow(/will be sent again/);
    expect(x.stripe.meter.size).toBe(0);
    x.stripe.setDown(false);
    await x.service.billing!.report();
    await x.service.billing!.report();
    const sent = [...x.stripe.meter.values()];
    expect(sent.map((s) => s["payload[value]"])).toEqual([String(0.02 * UNITS_PER_USD)]);
    expect(sent[0]["payload[stripe_customer_id]"]).toBe([...x.stripe.customers.keys()][0]);
    // The failed attempt and the good one used one identifier, so Stripe could count it only once.
    expect(new Set(x.stripe.requests.filter((r) => r.path.endsWith("meter_events")).map((r) => r.body.identifier)).size).toBe(1);

    const team = (await ana("/state")).state.hosted.team;
    const add = (usd: number) =>
      x.db.query("insert into usage (team_id, app, tenant, at, kind, call_type, cost_usd, billable) values ($1, 'ledgerly', 't', $2, 'model_call', 'spec', $3, true)", [
        team,
        x.clock.now,
        usd,
      ]);
    await add(0.00006);
    await x.service.billing!.report();
    expect(x.stripe.meter.size).toBe(1);
    await add(0.00004);
    await x.service.billing!.report();
    expect([...x.stripe.meter.values()].at(-1)!["payload[value]"]).toBe("1");
  });

  it("ends the subscription, billing what was used, before deleting an account, and deletes nothing if Stripe is down", async () => {
    const x = await setup();
    const ana = await x.person("Ana");
    const ask = await live(x, ana);
    await subscribe(x, ana);
    await ask();
    expect((await ana("/account/delete", { confirm: "someone@else" })).errors.confirm).toMatch(/Type ana@/);
    x.stripe.setDown(true);
    expect((await ana("/account/delete", { confirm: "ana@example.com" })).errors.confirm).toMatch(/nothing was deleted/);
    expect((await ana("/state")).state.account.name).toBe("Ana");
    x.stripe.setDown(false);
    expect((await ana("/account/delete", { confirm: "ana@example.com" })).ok).toBe(true);
    expect([...x.stripe.subs.values()].map((s) => s.status)).toEqual(["canceled"]);
    expect(x.stripe.meter.size).toBe(1);
    for (const t of ["users", "teams", "apps", "usage", "contracts", "sessions"]) expect([t, await x.db.query(`select 1 as x from ${t}`)]).toEqual([t, []]);
    expect((await ask()).status).toBe(401);
  });
});
