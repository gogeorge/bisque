import { type FormEvent, useEffect, useState } from "react";
import { PRODUCT } from "@bisquejs/core";
import { type Account, type AppSettings, appsOf, teamOf, useAccount, useAccountState } from "../account";
import { createApp, HOSTED, useCan } from "../backend";
import { buildContract } from "../builder/model";
import { readPlayground } from "../builder/store";
import { AccountSettings } from "../dashboard/AccountSettings";
import { APP_TABS, type AppTab, AppPage } from "../dashboard/AppPage";
import { Billing } from "../dashboard/Billing";
import { Team } from "../dashboard/Team";
import { DashNav } from "../dashboard/ui";
import { Link, navigate, useLocation } from "../router";
import { usePageTitle } from "../usePageTitle";
import { Field } from "./Auth";

export function Dashboard({ path }: { path: string }) {
  const account = useAccount();
  useAccountState();
  const { search } = useLocation();
  useEffect(() => {
    if (!account) navigate(`/login?next=${encodeURIComponent(path + search)}`, { replace: true });
  }, [account, path, search]);
  if (!account) return null;

  const match = /^\/dashboard\/apps\/([^/]+)(?:\/([^/]+))?$/.exec(path);
  if (match) return <AppDetail account={account} id={decodeURIComponent(match[1])} tab={match[2] ?? ""} />;
  if (path === "/dashboard/new") return <NewApp account={account} />;
  if (path === "/dashboard/team") return <Team account={account} />;
  if (path === "/dashboard/account") return <AccountSettings account={account} />;
  if (HOSTED && path === "/dashboard/billing") return <Billing account={account} />;
  return <Overview account={account} />;
}

function Overview({ account }: { account: Account }) {
  usePageTitle("Dashboard");
  const apps = appsOf(account.id);
  const canAdd = useCan()("keys");
  const playground = readPlayground();
  const team = teamOf(account.id);
  return (
    <div className="wrap dash">
      <header className="dash-head">
        <div>
          <p className="eyebrow">{account.company}</p>
          <h1>Your apps</h1>
        </div>
        {apps.length > 0 && canAdd && (
          <Link to="/dashboard/new" className="btn">
            Add an app
          </Link>
        )}
      </header>
      <DashNav current="apps" />
      {apps.length === 0 ? (
        <div className="welcome">
          <h2>Welcome, {account.name.split(" ")[0]}</h2>
          <p className="panel-lede">Three steps to your first view. You can do them in any order.</p>
          <ol className="welcome-steps">
            <li>
              <span className="wt-num">1</span>
              <div>
                <h3>Add your app</h3>
                <p>An app is one product you're adding {PRODUCT.name} to. It gets its own keys, contract, permissions and limits.</p>
                <Link to={`/dashboard/new${playground ? "?from=playground" : ""}`} className="btn btn-small">
                  Add an app
                </Link>
              </div>
            </li>
            <li data-done={playground ? "" : undefined}>
              <span className="wt-num">{playground ? "✓" : "2"}</span>
              <div>
                <h3>Describe your data</h3>
                <p>
                  {playground
                    ? `Your playground holds the ${playground.model.app} contract. Add an app and it comes along.`
                    : "Write the contract in the playground: a form for your resources, actions and slots."}
                </p>
                <Link to="/playground" className="btn btn-quiet btn-small">
                  {playground ? "Open the playground" : "Try the playground"}
                </Link>
              </div>
            </li>
            <li data-done={team.length ? "" : undefined}>
              <span className="wt-num">{team.length ? "✓" : "3"}</span>
              <div>
                <h3>Bring your team</h3>
                <p>Invite the people who'll build and review it. Roles decide who can see secret keys and sign reviews.</p>
                <Link to="/dashboard/team" className="btn btn-quiet btn-small">
                  {team.length ? "See your team" : "Invite people"}
                </Link>
              </div>
            </li>
          </ol>
        </div>
      ) : (
        <ul className="app-list">
          {apps.map((a) => (
            <li key={a.id}>
              <Link to={`/dashboard/apps/${a.id}`} className="app-row">
                <span className="app-row-name">{a.name}</span>
                <code>{a.id}</code>
                <span className={`env-badge env-${a.settings.environment}`}>{a.settings.environment === "production" ? "Production" : "Development"}</span>
                <span className="app-row-progress">{a.pushes[0] ? `Live: ${a.pushes[0].version}` : a.contract ? "Contract not pushed" : "No contract yet"}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function NewApp({ account }: { account: Account }) {
  usePageTitle("Add an app");
  const { searchParams } = useLocation();
  const playground = readPlayground();
  const playgroundOk = !!playground && buildContract(playground.model).ok;
  const [name, setName] = useState(() =>
    searchParams.get("from") === "playground" && playground ? playground.model.app.replace(/[-_]/g, " ").replace(/^\w/, (c) => c.toUpperCase()) : "",
  );
  const [origins, setOrigins] = useState("http://localhost:3000");
  const [environment, setEnvironment] = useState<AppSettings["environment"]>("development");
  const [useContract, setUseContract] = useState(playgroundOk);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const first = appsOf(account.id).length === 0;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = await createApp(account.id, {
      name,
      origins,
      environment,
      contract: useContract && playground ? { model: playground.model, review: null } : null,
    });
    if (r.ok) {
      navigate(`/dashboard/apps/${r.value.id}${r.value.contract ? "/contract" : ""}`);
    } else {
      setErrors(r.errors);
      const f = Object.keys(r.errors)[0];
      requestAnimationFrame(() => document.getElementById(f)?.focus());
    }
  };

  return (
    <div className="auth auth-wide">
      <p className="crumb">
        <Link to="/dashboard">← Your apps</Link>
      </p>
      <h1>{first ? "Add your first app" : "Add an app"}</h1>
      <p className="auth-lede">You can change all of this later in the app's settings.</p>
      <form onSubmit={submit} noValidate>
        <Field label="App name" name="name" autoComplete="off" value={name} onChange={setName} error={errors.name} hint="Your product's name. The app id is made from it." />
        <div className="field">
          <label htmlFor="origins">Allowed origins</label>
          <textarea
            id="origins"
            rows={3}
            value={origins}
            aria-invalid={!!errors.origins}
            aria-describedby={errors.origins ? "origins-hint origins-error" : "origins-hint"}
            onChange={(e) => setOrigins(e.target.value)}
          />
          <p className="field-hint" id="origins-hint">
            Where your app runs, one per line. Only these origins can call the conductor.
          </p>
          {errors.origins && (
            <p className="field-error" id="origins-error">
              {errors.origins}
            </p>
          )}
        </div>
        <fieldset className="set-radios">
          <legend>Environment</legend>
          <label>
            <input type="radio" name="env" checked={environment === "development"} onChange={() => setEnvironment("development")} />
            <span>
              <strong>Development</strong>
              <span className="cf-hint">Localhost allowed. Unsigned contracts can be served while you iterate.</span>
            </span>
          </label>
          <label>
            <input type="radio" name="env" checked={environment === "production"} onChange={() => setEnvironment("production")} />
            <span>
              <strong>Production</strong>
              <span className="cf-hint">https origins only, and every contract needs a signed review.</span>
            </span>
          </label>
        </fieldset>
        {playground && (
          <fieldset className="set-radios">
            <legend>Contract</legend>
            <label>
              <input type="radio" name="contract" checked={useContract} disabled={!playgroundOk} onChange={() => setUseContract(true)} />
              <span>
                <strong>The one in your playground</strong>
                <span className="cf-hint">
                  {playgroundOk
                    ? `${playground.model.app} ${playground.model.version}: ${playground.model.resources.length} resources, ${playground.model.intents.length} actions.`
                    : "It isn't valid yet. Fix it in the playground first."}
                </span>
              </span>
            </label>
            <label>
              <input type="radio" name="contract" checked={!useContract} onChange={() => setUseContract(false)} />
              <span>
                <strong>None yet</strong>
                <span className="cf-hint">Add one later from the app's Contract tab.</span>
              </span>
            </label>
          </fieldset>
        )}
        <button type="submit" className="btn btn-wide">
          Create app
        </button>
      </form>
    </div>
  );
}

function AppDetail({ account, id, tab }: { account: Account; id: string; tab: string }) {
  const app = appsOf(account.id).find((a) => a.id === id);
  const known = APP_TABS.some((t) => t.id === tab);
  usePageTitle(app ? app.name : "App not found");
  if (!app || !known) {
    return (
      <div className="wrap narrow-page">
        <h1>{app ? "Page not found" : "App not found"}</h1>
        <p>
          {app ? (
            <>
              <code>{app.name}</code> has no page called <code>{tab}</code>.
            </>
          ) : (
            <>
              No app in this account has the id <code>{id}</code>.
            </>
          )}
        </p>
        <p>
          <Link to={app ? `/dashboard/apps/${app.id}` : "/dashboard"} className="btn">
            {app ? `Back to ${app.name}` : "Back to your apps"}
          </Link>
        </p>
      </div>
    );
  }
  return <AppPage account={account} app={app} tab={tab as AppTab} />;
}
