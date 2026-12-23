# The hosted service

One server that gives teams what the public preview only simulates: accounts, teams with roles, apps with working keys, a conductor they all share, and paid plans through Stripe. It serves the dashboard, its API (`/api`), the conductor (`/v1`) and the site from one origin.

It is not published to npm and nothing here is deployed for you.

## Try it on your machine

```bash
pnpm --filter @bisquejs/hosted dev
```

Opens on http://localhost:8788 with a database in memory, made-up plans and a fake Stripe that charges nobody. Mail is at `/__dev/mail`. Set `ANTHROPIC_API_KEY` to get real answers.

## What you need to run it

| Setting                                      | What it is                                                                                                                                   |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `BISQUE_PUBLIC_URL`                          | Where people open it, starting with `https://`.                                                                                              |
| `DATABASE_URL`                               | A Postgres database. Tables are created and updated at start.                                                                                |
| `BISQUE_MASTER_KEY`                          | Encrypts app secret keys in the database: `openssl rand -base64 32`. Keep a copy elsewhere: without it, every app's keys have to be rotated. |
| `ANTHROPIC_API_KEY`                          | The service pays for every app's model calls with it.                                                                                        |
| `SMTP_URL`, `BISQUE_MAIL_FROM`               | A mail account, for confirmations, invitations and password resets.                                                                          |
| `BISQUE_PLANS`                               | Your plans, as JSON or the path of a JSON file. Start from [plans.example.json](plans.example.json).                                         |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Needed when a plan has a Stripe price.                                                                                                       |
| `STRIPE_METER_EVENT`                         | The meter's event name. Defaults to `bisque_model_use`.                                                                                      |
| `BISQUE_SITE_DIR`                            | The built site (`dist/site`). Set in the Dockerfile.                                                                                         |
| `BISQUE_TRUST_PROXY`                         | `1` when exactly one proxy of yours is in front. Sign-in limits then use the address it adds to `X-Forwarded-For`.                           |
| `PORT`                                       | Defaults to 8788.                                                                                                                            |

The server refuses to start when a required setting is missing. Put these in your host's secret store, not in the repository.

```bash
pnpm --filter @bisquejs/hosted build
docker build -t bisque-hosted apps/hosted
```

Several instances can run against one database: limits, proposals and sessions are shared through it.

The default model, Claude Opus 5.6, needs your Anthropic organization to allow 30 days of data retention.

## Setting up Stripe

Use Stripe's test mode first.

1. **Create a product with a monthly price** for each paid plan, and put the price id in `stripePrice`.
2. **For usage-based charges, create a meter** with the event name `bisque_model_use` that sums its values, then a metered monthly price on it, and put that id in `stripeMeteredPrice`. One unit is **$0.0001 of model use** at Anthropic's list price. A unit price of $0.0001 passes the cost on, and $0.00013 adds 30%. Set up a free allowance or tiers on the Stripe price.
3. **Add a webhook endpoint** at `https://your-address/api/stripe/webhook` for `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid` and `invoice.payment_failed`. Put its signing secret in `STRIPE_WEBHOOK_SECRET`.
4. **Turn on the customer portal**, and choose there whether customers can change or cancel plans.

The dashboard reads prices from Stripe, so it can't show one that Stripe won't charge. Tax, invoices and failed cards are handled by your Stripe settings.

## How charging works

- Model use is charged only while a team's plan has a metered price. It is reported once an hour, each report under its own id, so Stripe counts a repeat once. If Stripe can't be reached, the report is sent again the next hour. Stripe remembers ids for at least 24 hours, so after a longer outage compare the `meter_batches` table with the meter.
- Use in the last hour of a billing period may appear on the next invoice.
- `modelUsdPerMonth` stops an app's assistant at that much model use. It is checked before each request, so requests already running can go slightly past it.
- Months for plan limits are calendar months in UTC. Stripe bills from the day a team subscribes.
- A failed payment (`past_due`) keeps the plan while Stripe retries the card. When Stripe cancels the subscription, the team returns to the plan without a price.
- Deleting an account first reports its use and ends its subscription with a last invoice. If Stripe can't be reached, nothing is deleted.

## What it stores

- **Accounts:** names, email addresses, and passwords as salted scrypt hashes. Sessions and emailed links are stored as hashes.
- **Apps:** settings, contracts and secret keys, the keys encrypted with AES-256-GCM.
- **Use:** time, app, tenant id, model, token counts and cost. No prompts.
- **Open proposals:** the conversation so far, including the user's words and shared values, for up to 30 minutes. They are removed by the hourly clean-up.

Records from customers' databases never arrive here; that holds for the hosted conductor exactly as for your own.

## Tests

`npx vitest run apps/hosted` covers accounts, teams, apps and billing against a fake Stripe that speaks Stripe's HTTP API to the real Stripe library. Set `BISQUE_TEST_POSTGRES_URL` to run them on a Postgres server too, as CI does. `pnpm --filter @bisquejs/hosted test:e2e` drives the dashboard in a browser. **Nothing has been run against Stripe itself yet**: do a test-mode purchase before you take money.
