import { afterEach, expect } from "vitest";
import { signToken } from "@bisquejs/core";
import { contractHash, toManifest } from "@bisquejs/contract";
import { ScriptedProvider, toolUse } from "@bisquejs/conductor";
import type { HostedState } from "@bisquejs/site/rules";
import { financeContract } from "../../../examples/finance-fixture/src";
import { createService } from "../src/app";
import { memoryMailer } from "../src/mail";
import { parsePlans } from "../src/plans";
import { fakeStripe } from "./fake-stripe";
import { pgliteDb, serverDb } from "./pglite";

export const URL_ = "https://app.bisque.test";
export const KEY = Buffer.alloc(32, 7).toString("base64");
export const PLANS = [
  { id: "start", name: "Start", limits: { apps: 1, seats: 2, requestsPerMonth: 2, modelUsdPerMonth: null }, models: ["haiku"] },
  {
    id: "team",
    name: "Team",
    stripePrice: "price_team",
    stripeMeteredPrice: "price_use",
    limits: { apps: null, seats: null, requestsPerMonth: null, modelUsdPerMonth: 50 },
  },
];
const open: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const f of open.splice(0)) await f();
});

export type Reply = { status: number; ok: boolean; value: never; errors: Record<string, string>; state: HostedState };

export async function setup() {
  const clock = { now: Date.UTC(2026, 11, 10, 9) };
  const now = () => clock.now;
  // CI also runs these on a Postgres server, with several connections at once.
  const db = process.env.BISQUE_TEST_POSTGRES_URL ? await serverDb(process.env.BISQUE_TEST_POSTGRES_URL) : await pgliteDb();
  const stripe = await fakeStripe({ prices: { price_team: { amount: 4900 }, price_use: { amount: 1, metered: true } }, now });
  open.push(stripe.close, db.close);
  const mailer = memoryMailer();
  const models: string[] = [];
  const service = createService({
    db,
    masterKey: KEY,
    mailer,
    plans: parsePlans(PLANS),
    stripe: stripe.options,
    publicUrl: URL_,
    model: (id) => {
      const p = new ScriptedProvider(() => [toolUse("ask", { question: "Which?", options: ["a", "b"] })]);
      return {
        name: "scripted",
        complete: async (r) => {
          models.push(id);
          // A million input tokens at a known price, so costs are easy to check.
          return { ...(await p.complete(r)), model: id, usage: { input: 50_000, output: 10_000, cacheRead: 0, cacheWrite: 0 } };
        },
      };
    },
    now,
  });
  stripe.onWebhook(async (body, signature) => service.app.request("/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": signature }, body }));

  /** One browser: it keeps its cookie. */
  const browser = () => {
    let cookie = "";
    return async (path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> => {
      const r = await service.app.request(`/api${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { origin: URL_, cookie, "content-type": "application/json", ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const set = r.headers.get("set-cookie");
      if (set) cookie = set.split(";")[0];
      return { status: r.status, ...((await r.json()) as object) } as Reply;
    };
  };
  const token = (to: string) => new URL(/https:\S+/.exec(mailer.sent.filter((m) => m.to === to).at(-1)!.text)![0]).searchParams.get("token")!;
  const person = async (name: string, verify = true) => {
    const b = browser();
    const email = `${name.toLowerCase()}@example.com`;
    const r = await b("/signup", { name, email, company: `${name} Ltd`, password: "correct horse" });
    expect(r.errors).toBeUndefined();
    if (verify) await b("/verify", { token: token(email) });
    return b;
  };
  return { clock, db, stripe, mailer, service, models, browser, person, token };
}

export const manifest = toManifest(financeContract);
export const appBody = { name: "Ledgerly", origins: "https://ledgerly.example", environment: "development" };

/** Signs and pushes the finance contract from the dashboard, then asks the conductor as an end user of the app. */
export async function live(x: Awaited<ReturnType<typeof setup>>, b: Awaited<ReturnType<typeof x.person>>) {
  expect((await b("/apps/new", appBody)).errors).toBeUndefined();
  const hash = await contractHash(manifest);
  await b("/apps/ledgerly/contract", { model: { app: "ledgerly", version: "1.0.0", resources: [], intents: [], slots: [] } });
  expect((await b("/apps/ledgerly/push", { manifest })).errors.form).toMatch(/Sign the review/);
  await b("/apps/ledgerly/sign", { review: { version: "1.0.0", contractHash: hash, acknowledged: [] } });
  expect((await b("/apps/ledgerly/push", { manifest })).errors).toBeUndefined();
  const secret = (await b("/apps/ledgerly/secret", {})).value as string;
  return async (key = secret) => {
    const t = await signToken({ app: "ledgerly", tenant: "acme", sub: "u1", role: "member" }, key, 900, x.clock.now);
    const r = await x.service.app.request("/v1/propose", {
      method: "POST",
      headers: { authorization: `Bearer ${t}`, "content-type": "application/json", origin: "https://ledgerly.example" },
      body: JSON.stringify({ prompt: "hi", context: { slot: "dashboard.main", locale: "en", values: {} }, contract: { app: "ledgerly", version: "1.0.0", hash } }),
    });
    return { status: r.status, cors: r.headers.get("access-control-allow-origin"), body: (await r.json()) as { type?: string; message?: string; error?: string } };
  };
}

export async function subscribe(x: Awaited<ReturnType<typeof setup>>, b: Awaited<ReturnType<typeof x.person>>) {
  const url = (await b("/billing/checkout", { plan: "team" })).value as string;
  await x.stripe.pay(url.split("/").at(-1)!);
}
