import { type FormEvent, useEffect, useState } from "react";
import { ENV, PRODUCT } from "@bisque/core";
import { type Account, appsOf, createApp, deleteApp, type HostApp, rotateKeys, toggleStep, useAccount, useAccountState } from "../account";
import { CopyButton } from "../Copy";
import { Link, navigate } from "../router";
import { SETUP_STEPS } from "../steps";
import { usePageTitle } from "../usePageTitle";
import { Field } from "./Auth";

export function Dashboard({ path }: { path: string }) {
  const account = useAccount();
  useAccountState();
  useEffect(() => {
    if (!account) navigate(`/login?next=${encodeURIComponent(path)}`, { replace: true });
  }, [account, path]);
  if (!account) return null;

  const match = /^\/dashboard\/apps\/([^/]+)$/.exec(path);
  if (match) return <AppDetail account={account} id={decodeURIComponent(match[1])} />;
  if (path === "/dashboard/new") return <NewApp account={account} />;
  return <Overview account={account} />;
}

function Overview({ account }: { account: Account }) {
  usePageTitle("Dashboard");
  const apps = appsOf(account.id);
  return (
    <div className="wrap dash">
      <header className="dash-head">
        <div>
          <p className="eyebrow">{account.company}</p>
          <h1>Your apps</h1>
        </div>
        {apps.length > 0 && (
          <Link to="/dashboard/new" className="btn">
            Add an app
          </Link>
        )}
      </header>
      {apps.length === 0 ? (
        <div className="empty">
          <h2>Add your first app</h2>
          <p>An app is one product you're adding {PRODUCT.name} to. It gets its own keys, contract and limits.</p>
          <Link to="/dashboard/new" className="btn">
            Add an app
          </Link>
        </div>
      ) : (
        <ul className="app-list">
          {apps.map((a) => (
            <li key={a.id}>
              <Link to={`/dashboard/apps/${a.id}`} className="app-row">
                <span className="app-row-name">{a.name}</span>
                <code>{a.id}</code>
                <span className="app-row-progress">
                  {a.done.length} of {SETUP_STEPS.length} steps done
                </span>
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
  const [name, setName] = useState("");
  const [origins, setOrigins] = useState("http://localhost:3000");
  const [errors, setErrors] = useState<Record<string, string>>({});

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = createApp(account.id, { name, origins });
    if (r.ok) navigate(`/dashboard/apps/${r.value.id}`);
    else {
      setErrors(r.errors);
      const first = Object.keys(r.errors)[0];
      requestAnimationFrame(() => document.getElementById(first)?.focus());
    }
  };

  return (
    <div className="auth">
      <p className="crumb">
        <Link to="/dashboard">← Your apps</Link>
      </p>
      <h1>Add an app</h1>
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
        <button type="submit" className="btn btn-wide">
          Create app
        </button>
      </form>
    </div>
  );
}

function KeyRow({ label, value, secret }: { label: string; value: string; secret?: boolean }) {
  const [shown, setShown] = useState(!secret);
  return (
    <div className="key-row">
      <dt>
        <code>{label}</code>
      </dt>
      <dd>
        <code className="key-value">{shown ? value : `${value.slice(0, 8)}${"•".repeat(20)}`}</code>
        <span className="key-actions">
          {secret && (
            <button type="button" className="link-button" onClick={() => setShown((s) => !s)}>
              {shown ? "Hide" : "Reveal"}
            </button>
          )}
          <CopyButton text={value} className="link-button" />
        </span>
      </dd>
    </div>
  );
}

function AppDetail({ account, id }: { account: Account; id: string }) {
  const app = appsOf(account.id).find((a) => a.id === id);
  usePageTitle(app?.name ?? "App not found");
  if (!app) {
    return (
      <div className="wrap narrow-page">
        <h1>App not found</h1>
        <p>
          No app in this account has the id <code>{id}</code>.
        </p>
        <p>
          <Link to="/dashboard" className="btn">
            Back to your apps
          </Link>
        </p>
      </div>
    );
  }
  return <AppPage account={account} app={app} />;
}

function AppPage({ account, app }: { account: Account; app: HostApp }) {
  const [confirming, setConfirming] = useState<"rotate" | "delete" | null>(null);
  const env = `${PRODUCT.envPrefix}APP=${app.id}\n${ENV.publishableKey}=${app.publishableKey}\n${ENV.secretKey}=${app.secretKey}\n`;
  return (
    <div className="wrap dash">
      <p className="crumb">
        <Link to="/dashboard">← Your apps</Link>
      </p>
      <header className="dash-head">
        <div>
          <h1>{app.name}</h1>
          <p className="dash-meta">
            <code>{app.id}</code>
          </p>
        </div>
      </header>

      <div className="dash-grid">
        <section className="panel panel-steps" aria-labelledby="setup-heading">
          <h2 id="setup-heading">Setup</h2>
          <p className="panel-lede">
            {app.done.length} of {SETUP_STEPS.length} done. Ticks are your own notes: nothing checks them yet.
          </p>
          <ol className="checklist">
            {SETUP_STEPS.map((s) => {
              const done = app.done.includes(s.id);
              return (
                <li key={s.id} className={done ? "done" : ""}>
                  <input type="checkbox" id={`step-${s.id}`} checked={done} onChange={() => toggleStep(account.id, app.id, s.id)} />
                  <div>
                    <label htmlFor={`step-${s.id}`}>{s.title}</label>
                    <p>
                      {s.detail} <Link to={s.doc}>How</Link>
                    </p>
                  </div>
                </li>
              );
            })}
          </ol>
        </section>

        <div className="dash-side">
          <section className="panel" aria-labelledby="keys-heading">
            <h2 id="keys-heading">Keys</h2>
            <p className="panel-lede">Placeholders for now. They won't work against a real conductor.</p>
            <dl className="keys">
              <KeyRow label={ENV.publishableKey} value={app.publishableKey} />
              <KeyRow label={ENV.secretKey} value={app.secretKey} secret />
            </dl>
            <div className="panel-actions">
              <CopyButton text={env} label="Copy as .env" className="btn btn-quiet btn-small" />
            </div>
          </section>

          <section className="panel" aria-labelledby="origins-heading">
            <h2 id="origins-heading">Allowed origins</h2>
            <ul className="origin-list">
              {app.origins.map((o) => (
                <li key={o}>
                  <code>{o}</code>
                </li>
              ))}
            </ul>
          </section>

          <section className="panel" aria-labelledby="contract-heading">
            <h2 id="contract-heading">Contract and usage</h2>
            <p className="panel-lede">
              No contract pushed yet, so there's no usage to show. <Link to="/docs/operations">See the default limits.</Link>
            </p>
          </section>

          <section className="panel panel-danger" aria-labelledby="danger-heading">
            <h2 id="danger-heading">Change or remove</h2>
            {confirming === null && (
              <div className="panel-actions">
                <button type="button" className="btn btn-quiet btn-small" onClick={() => setConfirming("rotate")}>
                  Rotate keys
                </button>
                <button type="button" className="btn btn-quiet btn-small" onClick={() => setConfirming("delete")}>
                  Delete app
                </button>
              </div>
            )}
            {confirming === "rotate" && (
              <div>
                <p className="panel-lede">The current keys stop working straight away.</p>
                <div className="panel-actions">
                  <button
                    type="button"
                    className="btn btn-small"
                    onClick={() => {
                      rotateKeys(account.id, app.id);
                      setConfirming(null);
                    }}
                  >
                    Rotate keys
                  </button>
                  <button type="button" className="link-button" onClick={() => setConfirming(null)}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
            {confirming === "delete" && (
              <div>
                <p className="panel-lede">
                  Deletes <strong>{app.name}</strong> and its keys. This can't be undone.
                </p>
                <div className="panel-actions">
                  <button
                    type="button"
                    className="btn btn-danger btn-small"
                    onClick={() => {
                      deleteApp(account.id, app.id);
                      navigate("/dashboard");
                    }}
                  >
                    Delete app
                  </button>
                  <button type="button" className="link-button" onClick={() => setConfirming(null)}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
