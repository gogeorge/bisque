import { type FormEvent, useMemo, useState } from "react";
import { type ContractManifest, toManifest } from "@bisquejs/contract";
import { ENV } from "@bisquejs/core";
import type { Account, HostApp } from "../account";
import { deleteApp, HOSTED, rotateKeys, secretOf, toggleStep, updateGeneral, useCan, useHosted } from "../backend";
import type { Built } from "../builder/model";
import { CopyButton } from "../Copy";
import { Link, navigate } from "../router";
import { SETUP_STEPS } from "../steps";
import { usePageTitle } from "../usePageTitle";
import { Field } from "../pages/Auth";
import { appContract, envFile } from "./config";
import { usd } from "./Billing";
import { ContractTab } from "./ContractTab";
import { FeaturesTab, LimitsTab, PermissionsTab } from "./SettingsTabs";
import { Section, useHash, when } from "./ui";

export const APP_TABS = [
  { id: "", label: "Overview" },
  { id: "contract", label: "Contract" },
  { id: "permissions", label: "Permissions" },
  { id: "features", label: "Features" },
  { id: "limits", label: "Limits" },
  { id: "activity", label: "Activity" },
  { id: "settings", label: "Settings" },
] as const;
export type AppTab = (typeof APP_TABS)[number]["id"];

/** What every tab needs: the app's contract with its settings applied, its manifest and hash. */
export type AppCtx = { account: Account; app: HostApp; built: Built | null; manifest: ContractManifest | null; hash: string | null };

/** Steps the dashboard can check for itself, from the contract, the review and the pushes. */
export function autoSteps(app: HostApp, built: Built | null, hash: string | null): Record<string, boolean> {
  const valid = !!built?.ok;
  return {
    contract: valid,
    review: valid && !!hash && app.contract?.review?.contractHash === hash,
    push: valid && !!hash && app.pushes[0]?.hash === hash,
  };
}

export function AppPage({ account, app, tab }: { account: Account; app: HostApp; tab: AppTab }) {
  const current = APP_TABS.find((t) => t.id === tab) ?? APP_TABS[0];
  usePageTitle(current.id ? `${current.label} · ${app.name}` : app.name);
  const key = JSON.stringify([app.contract?.model, app.settings]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: key is the contract and settings by value.
  const { built, manifest } = useMemo(() => {
    const b = appContract(app);
    return { built: b, manifest: b?.ok ? toManifest(b.contract) : null };
  }, [key]);
  const hash = useHash(manifest);
  const ctx: AppCtx = { account, app, built, manifest, hash };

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
            <span className={`env-badge env-${app.settings.environment}`}>{app.settings.environment === "production" ? "Production" : "Development"}</span>
          </p>
        </div>
      </header>
      <nav className="dash-tabs" aria-label="App sections">
        <ul>
          {APP_TABS.map((t) => (
            <li key={t.id}>
              <Link to={`/dashboard/apps/${app.id}${t.id ? `/${t.id}` : ""}`} aria-current={t.id === current.id ? "page" : undefined}>
                {t.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {current.id === "" && <Overview {...ctx} />}
      {current.id === "contract" && <ContractTab {...ctx} />}
      {current.id === "permissions" && <PermissionsTab {...ctx} />}
      {current.id === "features" && <FeaturesTab {...ctx} />}
      {current.id === "limits" && <LimitsTab {...ctx} />}
      {current.id === "activity" && <ActivityTab {...ctx} />}
      {current.id === "settings" && <GeneralTab {...ctx} />}
    </div>
  );
}

/** `secret` fetches the key when someone asks for it. */
function KeyRow({ label, value, secret }: { label: string; value?: string; secret?: () => Promise<string | null> }) {
  const [shown, setShown] = useState<string | null>(value ?? null);
  return (
    <div className="key-row">
      <dt>
        <code>{label}</code>
      </dt>
      <dd>
        <code className="key-value">{shown ?? `sk_${HOSTED ? "live" : "fake"}_${"•".repeat(20)}`}</code>
        <span className="key-actions">
          {secret && (
            <button type="button" className="link-button" onClick={async () => setShown(shown ? null : await secret())}>
              {shown ? "Hide" : "Reveal"}
            </button>
          )}
          <CopyButton text={value ?? secret ?? ""} className="link-button" />
        </span>
      </dd>
    </div>
  );
}

function Overview({ account, app, built, hash }: AppCtx) {
  const auto = autoSteps(app, built, hash);
  const done = SETUP_STEPS.filter((s) => (s.id in auto ? auto[s.id] : app.done.includes(s.id))).length;
  const hosted = useHosted();
  const seesSecret = useCan()("secret");
  const used = hosted?.usage[app.id];
  const live = app.pushes[0];
  const to = (tab: AppTab) => `/dashboard/apps/${app.id}/${tab}`;
  const signed = auto.review ? app.contract?.review : null;
  return (
    <>
      <ul className="status-cards" aria-label="Status">
        <li>
          <span className="eyebrow">Contract</span>
          {app.contract ? (
            <strong>
              {app.contract.model.app} {app.contract.model.version}
            </strong>
          ) : (
            <strong>None yet</strong>
          )}
          <Link to={to("contract")}>{app.contract ? (built?.ok ? "Open" : "Fix it") : "Add one"}</Link>
        </li>
        <li>
          <span className="eyebrow">Review</span>
          <strong>{signed ? `Signed by ${signed.signer}` : app.contract ? "Not signed" : "—"}</strong>
          {app.contract && !signed && <Link to={to("contract")}>Sign it</Link>}
        </li>
        <li>
          <span className="eyebrow">Live version</span>
          <strong>{live ? `${live.version}${auto.push ? "" : " (older)"}` : "Not pushed"}</strong>
          {live && <span className="status-sub">{when(live.at)}</span>}
        </li>
        <li>
          <span className="eyebrow">Features</span>
          <strong>
            {[app.settings.features.actions && "Actions", app.settings.features.automations && "Automations", app.settings.features.themes && "Themes"]
              .filter(Boolean)
              .join(", ") || "Views only"}
          </strong>
          <Link to={to("features")}>Change</Link>
        </li>
      </ul>

      <div className="dash-grid">
        <section className="panel panel-steps" aria-labelledby="setup-heading">
          <h2 id="setup-heading">Setup</h2>
          <p className="panel-lede">
            {done} of {SETUP_STEPS.length} done. The dashboard checks the contract, review and push steps itself; tick the others as you go.
          </p>
          <ol className="checklist">
            {SETUP_STEPS.map((s) => {
              const isAuto = s.id in auto;
              const ok = isAuto ? auto[s.id] : app.done.includes(s.id);
              return (
                <li key={s.id} className={ok ? "done" : ""}>
                  <input
                    type="checkbox"
                    id={`step-${s.id}`}
                    checked={ok}
                    disabled={isAuto}
                    onChange={() => toggleStep(account.id, app.id, s.id)}
                    aria-describedby={isAuto ? `step-${s.id}-auto` : undefined}
                  />
                  <div>
                    <label htmlFor={`step-${s.id}`}>{s.title}</label>
                    <p>
                      {s.detail} {isAuto ? <Link to={to("contract")}>Open the contract</Link> : <Link to={s.doc}>How</Link>}
                    </p>
                    {isAuto && (
                      <p className="step-auto" id={`step-${s.id}-auto`}>
                        Checked by the dashboard
                      </p>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </section>

        <div className="dash-side">
          <section className="panel" aria-labelledby="keys-heading">
            <h2 id="keys-heading">Keys</h2>
            <p className="panel-lede">{HOSTED ? "Keep the secret key on your server." : "Placeholders for now. They won't work against a real conductor."}</p>
            <dl className="keys">
              <KeyRow label={ENV.publishableKey} value={app.publishableKey} />
              {seesSecret && <KeyRow key={app.publishableKey} label={ENV.secretKey} secret={() => secretOf(app)} />}
            </dl>
            <div className="panel-actions">
              <CopyButton
                text={async () => {
                  const secretKey = seesSecret ? await secretOf(app) : "";
                  return secretKey === null ? null : envFile({ ...app, secretKey }, hosted?.conductorUrl);
                }}
                label="Copy as .env"
                className="btn btn-quiet btn-small"
              />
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
            <p className="panel-lede">
              <Link to={to("settings")}>Change origins</Link>
            </p>
          </section>

          <section className="panel" aria-labelledby="usage-heading">
            <h2 id="usage-heading">Usage</h2>
            <p className="panel-lede">
              {HOSTED
                ? `This month: ${(used?.requests ?? 0).toLocaleString("en")} requests, ${(used?.tokens ?? 0).toLocaleString("en")} tokens, ${usd(used?.costUsd ?? 0)} of model use at list price.`
                : "This preview doesn't run a conductor, so there's no usage to show."}{" "}
              Limits are{" "}
              <Link to={to("limits")}>
                {app.settings.limits.userPerMinute} requests a minute per user and {app.settings.limits.tokensPerDay.toLocaleString("en")} tokens a day
              </Link>
              .
            </p>
          </section>
        </div>
      </div>
    </>
  );
}

function ActivityTab({ app }: AppCtx) {
  return (
    <Section title="Activity" lede="Changes to this app, newest first. Each one names who made it.">
      {app.activity.length ? (
        <ol className="activity">
          {app.activity.map((a) => (
            <li key={`${a.at}${a.what}`}>
              <time dateTime={a.at}>{when(a.at)}</time>
              <span>
                <strong>{a.who}</strong> {a.what.charAt(0).toLowerCase() + a.what.slice(1)}
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="panel-lede">Nothing yet.</p>
      )}
    </Section>
  );
}

function GeneralTab({ account, app }: AppCtx) {
  const [form, setForm] = useState({ name: app.name, origins: app.origins.join("\n"), environment: app.settings.environment });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const [confirming, setConfirming] = useState<"rotate" | "delete" | null>(null);
  const [typed, setTyped] = useState("");

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = await updateGeneral(account.id, app.id, form);
    setSaved(r.ok);
    if (!r.ok) {
      setErrors(r.errors);
      const first = Object.keys(r.errors)[0];
      requestAnimationFrame(() => document.getElementById(first === "name" ? "app-name" : first)?.focus());
    } else setErrors({});
  };

  return (
    <div className="set-stack">
      <Section
        title="General"
        lede={
          <>
            The app id, <code>{app.id}</code>, stays the same: your tokens and contract use it.
          </>
        }
      >
        <form onSubmit={submit} noValidate className="set-form">
          <Field label="App name" name="app-name" autoComplete="off" value={form.name} onChange={(v) => setForm((f) => ({ ...f, name: v }))} error={errors.name} />
          <div className="field">
            <label htmlFor="origins">Allowed origins</label>
            <textarea
              id="origins"
              rows={3}
              value={form.origins}
              aria-invalid={!!errors.origins}
              aria-describedby={errors.origins ? "origins-hint origins-error" : "origins-hint"}
              onChange={(e) => setForm((f) => ({ ...f, origins: e.target.value }))}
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
              <input type="radio" name="env" checked={form.environment === "development"} onChange={() => setForm((f) => ({ ...f, environment: "development" }))} />
              <span>
                <strong>Development</strong>
                <span className="cf-hint">Localhost origins allowed. Unsigned contracts can be served while you iterate.</span>
              </span>
            </label>
            <label>
              <input type="radio" name="env" checked={form.environment === "production"} onChange={() => setForm((f) => ({ ...f, environment: "production" }))} />
              <span>
                <strong>Production</strong>
                <span className="cf-hint">https origins only, and every contract needs a signed review.</span>
              </span>
            </label>
          </fieldset>
          <div className="panel-actions">
            <button type="submit" className="btn btn-small">
              Save
            </button>
            {saved && (
              <span className="saved-note" role="status">
                Saved
              </span>
            )}
          </div>
        </form>
      </Section>

      <Section title="Change or remove">
        <div className="panel panel-danger">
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
              <p className="panel-lede">The current keys stop working straight away. Update your environment before your next deploy.</p>
              <div className="panel-actions">
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => {
                    void rotateKeys(account.id, app.id);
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
                Deletes <strong>{app.name}</strong>, its keys, contract, settings and history. This can't be undone. Type <code>{app.id}</code> to confirm.
              </p>
              <div className="field">
                <label htmlFor="delete-confirm">App id</label>
                <input id="delete-confirm" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
              </div>
              <div className="panel-actions">
                <button
                  type="button"
                  className="btn btn-danger btn-small"
                  disabled={typed.trim() !== app.id}
                  onClick={async () => {
                    if ((await deleteApp(account.id, app.id))?.ok !== false) navigate("/dashboard");
                  }}
                >
                  Delete app
                </button>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => {
                    setConfirming(null);
                    setTyped("");
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      </Section>
    </div>
  );
}
