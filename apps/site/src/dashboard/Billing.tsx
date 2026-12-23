import { useEffect, useState } from "react";
import { MODEL_OPTIONS } from "@bisquejs/core";
import type { Account, PlanLimits, PlanOffer } from "../account";
import { checkout, HOSTED, portal, readPlans, useCan, useHosted } from "../backend";
import { Callout } from "../builder/steps";
import { useLocation } from "../router";
import { usePageTitle } from "../usePageTitle";
import { DashNav, Section, when } from "./ui";

const count = (n: number | null, one: string, many = `${one}s`) => (n === null ? `Any number of ${many}` : `${n.toLocaleString("en")} ${n === 1 ? one : many}`);
export const usd = (n: number) => n.toLocaleString("en", { style: "currency", currency: "USD" });

function limitLines(l: PlanLimits, models: string[], metered: boolean): string[] {
  return [
    count(l.apps, "app"),
    count(l.seats, "person", "people"),
    `${count(l.requestsPerMonth, "request")} a month`,
    models.length === MODEL_OPTIONS.length
      ? "Every model"
      : MODEL_OPTIONS.filter((o) => models.includes(o.id))
          .map((o) => o.label)
          .join(", "),
    ...(l.modelUsdPerMonth === null ? [] : [`Stops at ${usd(l.modelUsdPerMonth)} of model use a month`]),
    ...(metered ? ["Model use is charged on top, by what you use"] : []),
  ];
}

export function Billing({ account }: { account: Account }) {
  usePageTitle("Billing");
  const hosted = useHosted();
  const can = useCan()("billing");
  const paid = useLocation().searchParams.get("paid") === "1";
  const [plans, setPlans] = useState<PlanOffer[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (HOSTED) void readPlans().then((r) => r.ok && setPlans(r.value));
  }, []);
  if (!hosted) return null;
  const b = hosted.billing;
  const go = async (to: ReturnType<typeof portal>) => {
    setBusy(true);
    const r = await to;
    if (r.ok) location.assign(r.value);
    else setBusy(false);
  };
  const subscribed = !!b.status && !["canceled", "incomplete_expired"].includes(b.status);
  return (
    <div className="wrap dash">
      <header className="dash-head">
        <div>
          <p className="eyebrow">{account.company}</p>
          <h1>Billing</h1>
        </div>
      </header>
      <DashNav current="billing" />
      <div className="set-stack">
        {paid && <Callout tone="good">Thank you. If your new plan isn't shown yet, reload in a few seconds: Stripe is confirming the payment.</Callout>}
        {b.status === "past_due" && <Callout tone="bad">The last payment didn't go through. Update your card under Manage billing to keep your plan.</Callout>}
        <Section
          title="This month"
          lede="Counted per calendar month, in UTC. When the assistant corrects its own answer, that isn't a new request, but its tokens count."
        >
          <ul className="status-cards">
            <li>
              <span className="eyebrow">Plan</span>
              <strong>{b.plan?.name ?? "None"}</strong>
              {b.cancelsAt ? (
                <span className="status-sub">Ends {when(b.cancelsAt)}</span>
              ) : (
                b.renewsAt && subscribed && <span className="status-sub">Renews {when(b.renewsAt)}</span>
              )}
            </li>
            <li>
              <span className="eyebrow">Requests</span>
              <strong>{b.usage.requests.toLocaleString("en")}</strong>
              {b.plan?.limits.requestsPerMonth != null && <span className="status-sub">of {b.plan.limits.requestsPerMonth.toLocaleString("en")}</span>}
            </li>
            <li>
              <span className="eyebrow">Model use</span>
              <strong>{usd(b.usage.costUsd)}</strong>
              <span className="status-sub">{b.usage.tokens.toLocaleString("en")} tokens, at list price</span>
            </li>
            <li>
              <span className="eyebrow">People</span>
              <strong>{b.seats}</strong>
              {b.plan?.limits.seats != null && <span className="status-sub">of {b.plan.limits.seats}</span>}
            </li>
          </ul>
          {b.customer && can && (
            <div className="panel-actions">
              <button type="button" className="btn btn-small" disabled={busy} onClick={() => go(portal())}>
                Manage billing
              </button>
              <span className="cf-hint">Cards, invoices, changing or ending the plan. Opens Stripe.</span>
            </div>
          )}
        </Section>
        <Section title="Plans" lede={can ? undefined : "An owner or admin of the team can change the plan."}>
          <ul className="plan-cards">
            {plans.map((p) => (
              <li key={p.id} className="panel" data-current={p.id === b.plan?.id ? "" : undefined}>
                <h3>{p.name}</h3>
                {p.price && <p className="plan-price">{p.price}</p>}
                {p.describe && <p className="panel-lede">{p.describe}</p>}
                <ul>
                  {limitLines(p.limits, p.models, p.metered).map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
                {p.id === b.plan?.id ? (
                  <p className="wt-check">Your plan</p>
                ) : (
                  p.paid &&
                  can && (
                    <button type="button" className="btn btn-small" disabled={busy} onClick={() => go(subscribed ? portal() : checkout(p.id))}>
                      {subscribed ? `Change to ${p.name}` : `Choose ${p.name}`}
                    </button>
                  )
                )}
              </li>
            ))}
          </ul>
        </Section>
      </div>
    </div>
  );
}
