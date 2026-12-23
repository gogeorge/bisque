import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";
import { Pool } from "pg";
import Stripe from "stripe";
import { AnthropicProvider } from "@bisquejs/conductor";
import { createService } from "./app";
import { migrate, pgDb } from "./db";
import { smtpMailer } from "./mail";
import { parsePlans } from "./plans";
import { site } from "./static";

/** The production entry. README.md lists the settings. It refuses to start when one is missing, rather than run half set up. */
const need = (name: string) => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set; see apps/hosted/README.md`);
  return v;
};
const publicUrl = need("BISQUE_PUBLIC_URL").replace(/\/$/, "");
if (!publicUrl.startsWith("https://")) throw new Error("BISQUE_PUBLIC_URL must start with https://, or session cookies would travel in the clear");
need("ANTHROPIC_API_KEY");
const plansText = need("BISQUE_PLANS");
const plans = parsePlans(JSON.parse(plansText.trimStart().startsWith("[") ? plansText : await readFile(plansText, "utf8")));

const db = pgDb(new Pool({ connectionString: need("DATABASE_URL"), max: 10 }));
await migrate(db);

// Behind a proxy the connection's address is the proxy's, and without one a forwarded header is the caller's own claim.
const proxied = process.env.BISQUE_TRUST_PROXY === "1";
const clientIp = (c: Context) => (proxied && c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim()) || getConnInfo(c).remote.address || "unknown";

const service = createService({
  db,
  masterKey: need("BISQUE_MASTER_KEY"),
  mailer: smtpMailer(need("SMTP_URL"), need("BISQUE_MAIL_FROM")),
  plans,
  ...(plans.some((p) => p.stripePrice)
    ? { stripe: { stripe: new Stripe(need("STRIPE_SECRET_KEY")), webhookSecret: need("STRIPE_WEBHOOK_SECRET"), meterEvent: process.env.STRIPE_METER_EVENT ?? "bisque_model_use" } }
    : {}),
  publicUrl,
  model: (model) => new AnthropicProvider({ model }),
  clientIp,
});
if (process.env.BISQUE_SITE_DIR) site(service.app, resolve(process.env.BISQUE_SITE_DIR));

const tick = () => service.housekeeping().catch((e) => console.error("[housekeeping]", e));
void tick();
const timer = setInterval(tick, 3_600_000);
const port = Number(process.env.PORT ?? 8788);
const server = serve({ fetch: service.app.fetch, port });
console.log(`Bisque hosted service on port ${port}, for ${publicUrl}`);
for (const s of ["SIGINT", "SIGTERM"] as const)
  process.once(s, () => {
    clearInterval(timer);
    server.close(() => process.exit(0));
  });
