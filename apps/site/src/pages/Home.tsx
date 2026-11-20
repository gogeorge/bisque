import { lazy, Suspense } from "react";
import { PRODUCT } from "@bisque/core";
import { Link } from "../router";
import { usePageTitle } from "../usePageTitle";

const LiveDemo = lazy(() => import("../demo/LiveDemo"));

const STEPS = [
  { title: "You write a contract", body: "It lists the resources, fields, actions and page slots people may use. A command drafts it from your schema." },
  { title: "A person signs it", body: "A review sheet shows everything exposed on one screen. The contract can't be pushed until someone with a name signs it." },
  { title: "Your users ask", body: "In a composer inside your app. The model gets their words and your schema, and answers with a declarative spec." },
  { title: "It runs on your side", body: "Your app validates the spec, runs its query in the browser or as one query in your database, and draws it with your theme." },
];

const KINDS = [
  {
    title: "Views",
    ask: "Sankey of each product's share of sales by key account",
    body: "Charts, tables and KPIs in a slot on one of your pages, or as a page of their own in your navigation. They follow the page they're on, like the month in view.",
  },
  {
    title: "Tools that act",
    ask: "Draft a 10% campaign for every product with lots expiring in 30 days",
    body: "Tables whose rows call actions you declared, with arguments checked against your schema. One confirm dialog your app renders, then undo.",
  },
  {
    title: "Automations",
    ask: "Email me expiring lots every Monday",
    body: "Rules your scheduler runs on its own: a digest, an alert, or up to four steps per row. Only actions you mark safe to run unattended, and messages only ever go to the rule's owner.",
  },
];

const CAPABILITIES = [
  ["Numbers mean one thing", "Declare \u201csales value\u201d once in the contract. Every view uses your definition, and its card says so."],
  ["Worth checking, in plain words", "Each proposal says what it adds up and what it doesn't, and which date picks the period. Written by code, not the model."],
  ["Queries in your database", "Views run in the browser, or as one parameterised query in PostgreSQL or SQLite, scoped to the tenant."],
  ["Templates, reviewed", "Members offer a view to the workspace. An admin previews and approves it, and everyone adds a copy checked against their own role."],
  ["Automations", "\u201cEmail me when\u2026\u201d rules that your server runs on its schedule, under the same contract."],
  ["Works with A2UI", "Any saved view exports as an A2UI surface for agents' clients, and presses come back as checked actions."],
  ["Your choice of model", "Anthropic, OpenAI or Gemini, with fallback between them, per-tenant limits and daily token budgets."],
  ["Fit for large customers", "The model sees only what the user's role can read, focused on the question, so hundreds of tables don't cost accuracy."],
];

const GUARANTEES = [
  ["Records stay with you", "No record value reaches the conductor, except fields you mark shareable and rough count buckets. Queries run in the browser or your database."],
  ["The model only proposes", "The conductor has no tool that writes or saves. It can only suggest a spec, ask a question or explain a limit."],
  ["Your app has the final say", "Every proposal is validated again in your app, against your contract and the user's role."],
  ["Explanations come from code", "What a view does is written by a deterministic describer that reads the spec, not by the model."],
  ["Writes use your functions", "A view can only call actions you declared, with arguments checked against your schema."],
  ["Confirmations are yours", "Actions that need approval open a dialog your app renders, listing the exact arguments."],
  ["No code in specs", "No CSS, URLs or HTML. Styling comes from typed theme tokens that you set."],
  ["Nothing is overwritten", "Every change is a new revision, and undo writes forward instead of rewriting history."],
];

const CONTRACT_SNIPPET = `export default defineBisque({
  app: "fernhill",
  version: "1.0.0",
  resources: {
    accounts: {
      fields: { id: z.string(), name: z.string() },
      values: { name: "share" },  // reviewed: names may reach the model
    },
    orders: {
      fields: {
        account_id: ref("accounts"),
        units: z.number().meta({ unit: "units" }),
        revenue: z.number().meta({ unit: "USD" }),
      },
      cap: 5000,
    },
  },
  intents: {
    "price.set": {
      describe: "Set a sell price",
      args: z.object({ productId: z.string(), price: z.number().positive() }),
      policy: "confirm",  // your dialog, the exact values
      money: true,
    },
  },
  slots: {
    "home.main": { accepts: ["spec"], label: "on the home page" },
  },
});`;

const REVIEW_SNIPPET = `${PRODUCT.name} review sheet: fernhill contract 1.0.0 (not yet signed)
EXPOSED            accounts(2 fields) orders(3 fields)
SHARED WITH MODEL  accounts.name (values: share)
                   <- confirm: these values reach the model
INTENTS            price.set  confirm  ok
Sign:  ${PRODUCT.cli} review --sign "you@fernhill"
       (blocks ${PRODUCT.cli} push until signed)`;

export function Home() {
  usePageTitle();
  return (
    <>
      <section className="hero wrap">
        <h1>Let your users build the views you never got round to.</h1>
        <div className="hero-side">
          <p className="lede">
            People inside your app ask for charts, tables and tools in plain language. A contract you sign sets the limits. The result runs in your app, on their data, and the
            model never sees a record.
          </p>
          <div className="actions">
            <a href="/demo/" className="btn">
              Try the live demo
            </a>
            <Link to="/signup" className="btn btn-quiet">
              Create an account
            </Link>
          </div>
        </div>
      </section>

      <section className="wrap demo-section" aria-label="Example">
        <Suspense fallback={<div className="demo-loading">Loading the example…</div>}>
          <LiveDemo />
        </Suspense>
      </section>

      <section className="wrap section">
        <h2>What your users can make</h2>
        <p className="section-lede">
          Three kinds of things, each inside the contract you signed. <a href="/demo/">The live demo</a> has all three, on a sample sales app.
        </p>
        <ul className="kinds">
          {KINDS.map((k) => (
            <li key={k.title}>
              <h3>{k.title}</h3>
              <p className="kinds-ask">“{k.ask}”</p>
              <p>{k.body}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="wrap section">
        <h2>How it gets into your app</h2>
        <ol className="steps">
          {STEPS.map((s) => (
            <li key={s.title}>
              <h3>{s.title}</h3>
              <p>{s.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="section band">
        <div className="wrap">
          <h2>Your engineers stay in charge of the boundary</h2>
          <p className="section-lede">
            The contract is code in your repository. It changes in pull requests, a CI check catches views a change would break, and a coding agent can draft it but not sign it.
          </p>
          <div className="code-pair">
            <figure>
              <figcaption>
                <code>{PRODUCT.configFile}</code>
              </figcaption>
              {/* biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, so the keyboard has to be able to reach it. */}
              <pre className="code-static" tabIndex={0}>
                {CONTRACT_SNIPPET}
              </pre>
            </figure>
            <figure>
              <figcaption>
                <code>{PRODUCT.cli} review</code>
              </figcaption>
              {/* biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, so the keyboard has to be able to reach it. */}
              <pre className="code-static" tabIndex={0}>
                {REVIEW_SNIPPET}
              </pre>
            </figure>
          </div>
        </div>
      </section>

      <section className="wrap section">
        <h2>What holds, every time</h2>
        <p className="section-lede">
          Each of these has tests in the codebase. <Link to="/docs/security">See where they're enforced.</Link>
        </p>
        <dl className="guarantees">
          {GUARANTEES.map(([term, text]) => (
            <div key={term}>
              <dt>{term}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="wrap section">
        <h2>Built for numbers people act on</h2>
        <p className="section-lede">Views your customers can trust in front of their own customers.</p>
        <dl className="guarantees">
          {CAPABILITIES.map(([term, text]) => (
            <div key={term}>
              <dt>{term}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="wrap section not-yet">
        <h2>What it doesn't do yet</h2>
        <p className="section-lede">Better you hear this now than in week three.</p>
        <ul>
          <li>Users add views, tools and automations in the places you declare, and the model never writes code that runs.</li>
          <li>Automations run on your scheduler and send through your channels. {PRODUCT.name} doesn't host a scheduler or send email itself.</li>
          <li>
            React and Next.js are the supported hosts, and <code>{PRODUCT.cli} introspect</code> reads Supabase migrations only.
          </li>
          <li>SQL execution covers PostgreSQL and SQLite. Other databases can serve queries through the in-memory executor.</li>
          <li>The A2UI export follows the published descriptions of the format and hasn't been certified against its specification.</li>
          <li>
            The packages aren't published yet. <Link to="/docs/quickstart">The quickstart</Link> says how to install them for now.
          </li>
        </ul>
      </section>

      <section className="wrap closing">
        <h2>Start with one slot on one page.</h2>
        <div className="actions">
          <Link to="/signup" className="btn">
            Create an account
          </Link>
          <a href="/demo/" className="btn btn-quiet">
            Try the live demo
          </a>
        </div>
      </section>
    </>
  );
}
