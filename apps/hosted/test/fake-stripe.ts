import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import Stripe from "stripe";

type Obj = Record<string, unknown>;
type Sub = Obj & { id: string; customer: string; status: string; created: number };

/**
 * A stand-in for Stripe's HTTP API, holding just enough to test billing with
 * the real Stripe library: no network, no account, no money. Its checkout page
 * is a link that "pays" and sends the signed webhook a real payment would.
 */
export async function fakeStripe(opts: { prices: Record<string, { amount: number; metered?: boolean }>; now?: () => number }) {
  const now = opts.now ?? Date.now;
  const seconds = () => Math.floor(now() / 1000);
  const id = (p: string) => `${p}_${randomBytes(8).toString("hex")}`;
  const customers = new Map<string, Obj>();
  const sessions = new Map<string, Obj & { status: string; customer: string; lines: string[]; success_url: string }>();
  const subs = new Map<string, Sub>();
  /** Accepted meter events by identifier: a repeat is dropped, as Stripe does. */
  const meter = new Map<string, Record<string, string>>();
  const requests: { method: string; path: string; body: Record<string, string> }[] = [];
  let down = false;
  const secret = "whsec_test_only";
  let webhook: ((body: string, signature: string) => Promise<unknown>) | null = null;

  const price = (p: string) => ({
    id: p,
    object: "price",
    currency: "usd",
    unit_amount: opts.prices[p].amount,
    recurring: { interval: "month", interval_count: 1, usage_type: opts.prices[p].metered ? "metered" : "licensed" },
  });
  const list = (data: Obj[]) => ({ object: "list", data, has_more: false, url: "" });

  async function send(type: string, object: Obj) {
    const body = JSON.stringify({ id: id("evt"), object: "event", type, created: seconds(), data: { object } });
    await webhook?.(body, await stripe.webhooks.generateTestHeaderStringAsync({ payload: body, secret }));
  }

  async function pay(sessionId: string) {
    const s = sessions.get(sessionId);
    if (s?.status !== "open") throw new Error("this checkout is not open");
    s.status = "complete";
    const sub: Sub = {
      id: id("sub"),
      object: "subscription",
      customer: s.customer,
      status: "active",
      created: seconds(),
      cancel_at: null,
      cancel_at_period_end: false,
      items: list(s.lines.map((p) => ({ id: id("si"), price: price(p), current_period_start: seconds(), current_period_end: seconds() + 30 * 86_400 }))),
    };
    subs.set(sub.id, sub);
    await send("checkout.session.completed", { id: sessionId, object: "checkout.session", customer: s.customer, subscription: sub.id });
    return s.success_url;
  }

  async function change(subId: string, over: Obj) {
    const s = Object.assign(subs.get(subId)!, over);
    await send(s.status === "canceled" ? "customer.subscription.deleted" : "customer.subscription.updated", s);
  }

  async function handle(method: string, url: URL, b: Record<string, string>): Promise<unknown> {
    const path = url.pathname;
    let m: RegExpExecArray | null;
    if (method === "POST" && path === "/v1/customers") {
      const c = { id: id("cus"), object: "customer", email: b.email, name: b.name, metadata: { team: b["metadata[team]"] } };
      customers.set(c.id, c);
      return c;
    }
    if (method === "GET" && (m = /^\/v1\/prices\/(\w+)$/.exec(path)) && opts.prices[m[1]]) return price(m[1]);
    if (path === "/v1/checkout/sessions") {
      if (method === "GET") return list([...sessions.values()].filter((s) => s.customer === url.searchParams.get("customer") && s.status === url.searchParams.get("status")));
      const lines = [0, 1].flatMap((i) => b[`line_items[${i}][price]`] ?? []);
      // As Stripe does: a metered price takes no quantity, and any other needs one.
      lines.forEach((p, i) => {
        if (!!opts.prices[p]?.metered === `line_items[${i}][quantity]` in b) throw new Error(`bad quantity for ${p}`);
      });
      const s = { id: id("cs"), object: "checkout.session", status: "open", customer: b.customer, lines, success_url: b.success_url, url: "" };
      s.url = `http://127.0.0.1:${port}/pay/${s.id}`;
      sessions.set(s.id, s);
      return s;
    }
    if (method === "POST" && (m = /^\/v1\/checkout\/sessions\/(\w+)\/expire$/.exec(path))) return Object.assign(sessions.get(m[1])!, { status: "expired" });
    if (method === "GET" && path === "/v1/subscriptions") return list([...subs.values()].filter((s) => s.customer === url.searchParams.get("customer")));
    if (method === "DELETE" && (m = /^\/v1\/subscriptions\/(\w+)$/.exec(path))) return Object.assign(subs.get(m[1])!, { status: "canceled" });
    if (method === "POST" && path === "/v1/billing_portal/sessions")
      return { id: id("bps"), object: "billing_portal.session", url: `http://127.0.0.1:${port}/portal/${b.customer}` };
    if (method === "POST" && path === "/v1/billing/meter_events") {
      if (!meter.has(b.identifier)) meter.set(b.identifier, b);
      return { object: "billing.meter_event", identifier: b.identifier };
    }
    throw new Error(`the fake has no ${method} ${path}`);
  }

  const read = async (r: IncomingMessage) => {
    let s = "";
    for await (const c of r) s += c;
    return s;
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://fake");
    const json = (status: number, v: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(v));
    try {
      const paid = /^\/pay\/(\w+)$/.exec(url.pathname);
      if (paid) return void res.writeHead(303, { location: await pay(paid[1]) }).end();
      if (url.pathname.startsWith("/portal/")) return void res.writeHead(200, { "content-type": "text/plain" }).end("The fake Stripe portal");
      const body = Object.fromEntries(new URLSearchParams(await read(req)));
      requests.push({ method: req.method!, path: url.pathname, body });
      if (down) return void json(500, { error: { type: "api_error", message: "the fake is down" } });
      json(200, await handle(req.method!, url, body));
    } catch (e) {
      json(400, { error: { type: "invalid_request_error", message: e instanceof Error ? e.message : String(e) } });
    }
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as AddressInfo).port;
  const stripe = new Stripe("sk_test_fake", { host: "127.0.0.1", port, protocol: "http", maxNetworkRetries: 0, telemetry: false });

  return {
    stripe,
    options: { stripe, webhookSecret: secret, meterEvent: "bisque_model_use" },
    customers,
    sessions,
    subs,
    meter,
    requests,
    pay,
    change,
    send,
    onWebhook: (f: typeof webhook) => void (webhook = f),
    setDown: (v: boolean) => void (down = v),
    close: () => new Promise<void>((ok) => server.close(() => ok())),
  };
}
