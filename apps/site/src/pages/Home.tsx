import { useAccount } from "../account";
import { lazy, Suspense } from "react";
import { PRODUCT } from "@crasi/bisque-core";
import { Link } from "../router";
import { usePageTitle } from "../usePageTitle";

const LiveDemo = lazy(() => import("../demo/LiveDemo"));

const STEPS = [
  { title: "You write a contract", body: "It lists the resources, fields, actions and page slots people may use. A command drafts it from your schema." },
  { title: "A person signs it", body: "A review sheet shows everything exposed on one screen. The contract can't be pushed until someone with a name signs it." },
  { title: "Your users ask", body: "In a composer inside your app. The model gets their words and your schema, and answers with a declarative spec." },
  { title: "It runs in their browser", body: "Your app validates the spec, runs its query on data it already holds, and draws it with your theme." },
];

const GUARANTEES = [
  ["Records stay in the browser", "No record value reaches the conductor, except fields you mark shareable and rough count buckets."],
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

const DASH_FEATURES = [
  { title: "Permissions per role", body: "What each of your users' roles may read and do, and who may share views or change the theme. Written as the contract's roles." },
  { title: "Features you switch on", body: "Actions, themes and automations, with their channels, schedules and which actions may run unattended." },
  { title: "Limits and models", body: "Requests a minute, tokens a day, and the model providers to try in order. Written to your environment and conductor route." },
  { title: "A team with roles", body: "Owners, admins, developers and viewers. Only some can see secret keys, and only a person can sign a review." },
];

export function Home() {
  usePageTitle();
  const account = useAccount();
  return (
    <>
      <section className="hero wrap">
        <h1>Let your users build the views you never got round to.</h1>
        <div className="hero-side">
          <p className="lede">
            People inside your app ask for charts, tables and tools in plain language. A contract you sign sets the limits. The result runs in their browser, on their data, and the
            model never sees a record.
          </p>
          <div className="actions">
            <Link to="/playground" className="btn">
              Try it in the playground
            </Link>
            <Link to="/docs/quickstart" className="btn btn-quiet">
              Read the quickstart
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
        <h2>Every setting is code you can read</h2>
        <p className="section-lede">
          The dashboard keeps your apps, keys and team. Each switch shows the line of config it writes, so nothing lives only in a console.{" "}
          <Link to="/docs/dashboard">How the dashboard works</Link>
        </p>
        <ul className="feature-grid">
          {DASH_FEATURES.map((f) => (
            <li key={f.title}>
              <h3>{f.title}</h3>
              <p>{f.body}</p>
            </li>
          ))}
        </ul>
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

      <section className="wrap section not-yet">
        <h2>What it doesn't do yet</h2>
        <p className="section-lede">Better you hear this now than in week three.</p>
        <ul>
          <li>Views run on data in the browser, or on your server through one query route. Translating queries to SQL comes next.</li>
          <li>Automations deliver only to the person who set them up, on channels your app declares. Sending to anyone else isn't supported.</li>
          <li>
            React and Next.js are the supported hosts, and <code>{PRODUCT.cli} introspect</code> reads Supabase migrations only.
          </li>
          <li>
            The packages aren't published yet. <Link to="/docs/quickstart">The quickstart</Link> says how to install them for now.
          </li>
        </ul>
      </section>

      <section className="wrap closing">
        <h2>Start with one slot on one page.</h2>
        <div className="actions">
          <Link to="/playground" className="btn">
            Write a contract in the playground
          </Link>
          {account ? (
            <Link to="/dashboard" className="btn btn-quiet">
              Open your dashboard
            </Link>
          ) : (
            <Link to="/signup" className="btn btn-quiet">
              Create an account
            </Link>
          )}
        </div>
      </section>
    </>
  );
}
