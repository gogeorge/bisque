import { resolve } from "node:path";
import { serve } from "@hono/node-server";
import { MODEL_OPTIONS, resolveModel } from "@bisquejs/core";
import { AnthropicProvider, ScriptedProvider, toolUse } from "@bisquejs/conductor";
import { createService } from "./src/app";
import { memoryMailer } from "./src/mail";
import { parsePlans } from "./src/plans";
import { site } from "./src/static";
import { fakeStripe } from "./test/fake-stripe";
import { pgliteDb } from "./test/pglite";

/**
 * The whole service on this machine, for development and the browser tests:
 * a database in memory, a fake Stripe, and mail you read at /__dev/mail. The
 * plans and prices are made up. Never deploy this; src/serve.ts is the real one.
 */
const port = Number(process.env.PORT ?? 8788);
const publicUrl = `http://localhost:${port}`;
const stripe = await fakeStripe({ prices: { price_dev_team: { amount: 4900 }, price_dev_use: { amount: 1, metered: true } } });
const mailer = memoryMailer();
const service = createService({
  db: await pgliteDb(),
  masterKey: Buffer.alloc(32, 1).toString("base64"),
  mailer,
  plans: parsePlans([
    { id: "start", name: "Start", describe: "To try it out.", limits: { apps: 1, seats: 2, requestsPerMonth: 100, modelUsdPerMonth: 5 }, models: ["haiku", "sonnet"] },
    {
      id: "team",
      name: "Team",
      describe: "For an app in production.",
      stripePrice: "price_dev_team",
      stripeMeteredPrice: "price_dev_use",
      limits: { apps: null, seats: null, requestsPerMonth: null, modelUsdPerMonth: 500 },
    },
  ]),
  stripe: stripe.options,
  publicUrl,
  model: (model) =>
    process.env.ANTHROPIC_API_KEY
      ? new AnthropicProvider({ model })
      : new ScriptedProvider(() => [
          toolUse("ask", { question: `Set ANTHROPIC_API_KEY to hear from ${MODEL_OPTIONS.find((o) => o.id === resolveModel(model))?.label ?? model}.`, options: ["OK", "Later"] }),
        ]),
});
stripe.onWebhook(async (body, signature) => service.app.request("/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": signature }, body }));
service.app.get("/__dev/mail", (c) => c.json(mailer.sent));
site(service.app, resolve(import.meta.dirname, "dist/site"));
serve({ fetch: service.app.fetch, port, hostname: "127.0.0.1" });
console.log(`Development service on ${publicUrl} (mail: ${publicUrl}/__dev/mail)`);
