import { type FormEvent, useState } from "react";
import { type Account, exportAccount, type Notifications } from "../account";
import { changePassword, deleteAccount, HOSTED, setNotifications, updateProfile, useHosted } from "../backend";
import { Field } from "../pages/Auth";
import { navigate } from "../router";
import { usePageTitle } from "../usePageTitle";
import { DashNav, Section, Switch, when } from "./ui";

const NOTIFY: { id: keyof Notifications; label: string; hint: string }[] = [
  { id: "automationAlerts", label: "Automation alerts", hint: "When a user's automation keeps failing or stops working, so you can fix the cause." },
  { id: "reviewReminders", label: "Review reminders", hint: "When a contract changes and its review sheet needs signing again." },
  { id: "weeklyUsage", label: "Weekly usage", hint: "Every Monday: requests, model tokens and limit hits, per app." },
  { id: "productNews", label: "Product news", hint: "New features and changes that need you to act. A few a year." },
];

/** Automations run in the customer's own app and reviews on this page, so the service has no events to send those two for. */
const OFFERED = NOTIFY.filter((n) => !HOSTED || n.id === "weeklyUsage" || n.id === "productNews");

function focusFirst(errors: Record<string, string>, prefix = "") {
  const f = Object.keys(errors)[0];
  if (f) requestAnimationFrame(() => document.getElementById(prefix + f)?.focus());
}

export function AccountSettings({ account }: { account: Account }) {
  usePageTitle("Account");
  return (
    <div className="wrap dash">
      <header className="dash-head">
        <div>
          <p className="eyebrow">{account.company}</p>
          <h1>Account</h1>
        </div>
      </header>
      <DashNav current="account" />
      <div className="set-stack set-narrow">
        <Profile account={account} />
        <Password account={account} />
        <Section title="Email notifications" lede={`Sent to ${account.email}. Changes save straight away.`}>
          <div className="set-switches">
            {OFFERED.map((n) => (
              <Switch
                key={n.id}
                label={n.label}
                hint={n.hint}
                checked={account.notifications[n.id]}
                onChange={(v) => setNotifications(account.id, { ...account.notifications, [n.id]: v })}
              />
            ))}
          </div>
        </Section>
        <Section
          title="Your data"
          lede={`Everything this ${HOSTED ? "team" : "account"} holds: profile, team, apps, contracts, settings and history. ${HOSTED ? "Secret keys are left out." : "No password is stored, so none is included."}`}
        >
          <button
            type="button"
            className="btn btn-quiet btn-small"
            onClick={() => {
              const blob = new Blob([JSON.stringify(exportAccount(account.id), null, 2)], { type: "application/json" });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = `${account.company.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "account"}-export.json`;
              a.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            }}
          >
            Download as JSON
          </button>
        </Section>
        <DeleteAccount account={account} />
      </div>
    </div>
  );
}

function Profile({ account }: { account: Account }) {
  const [form, setForm] = useState({ name: account.name, email: account.email, company: account.company });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<string | null>(null);
  const hosted = useHosted();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = await updateProfile(account.id, form);
    setSaved(r.ok ? (r.value ?? "Saved") : null);
    setErrors(r.ok ? {} : r.errors);
    if (!r.ok) focusFirst(r.errors, "profile-");
  };
  const set = (k: keyof typeof form) => (v: string) => {
    setSaved(null);
    setForm((f) => ({ ...f, [k]: v }));
  };
  return (
    <Section title="Profile">
      <form onSubmit={submit} noValidate className="set-form">
        <Field label="Your name" name="profile-name" autoComplete="name" value={form.name} onChange={set("name")} error={errors.name} />
        <Field label="Email" name="profile-email" type="email" autoComplete="email" value={form.email} onChange={set("email")} error={errors.email} hint="You log in with this." />
        {(!hosted || hosted.role === "owner") && (
          <Field label="Company or project" name="profile-company" autoComplete="organization" value={form.company} onChange={set("company")} error={errors.company} />
        )}
        <div className="panel-actions">
          <button type="submit" className="btn btn-small">
            Save profile
          </button>
          {saved && (
            <span className="saved-note" role="status">
              {saved}
            </span>
          )}
        </div>
      </form>
    </Section>
  );
}

function Password({ account }: { account: Account }) {
  const [form, setForm] = useState({ current: "", next: "", confirm: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [done, setDone] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = await changePassword(account.id, form);
    setDone(r.ok);
    setErrors(r.ok ? {} : r.errors);
    if (r.ok) setForm({ current: "", next: "", confirm: "" });
    else focusFirst(r.errors, "pw-");
  };
  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  return (
    <Section
      title="Password"
      lede={
        account.passwordChangedAt
          ? `Last changed ${when(account.passwordChangedAt)}.`
          : HOSTED
            ? undefined
            : "This is a simulation: passwords are checked here, then discarded. Don't use a real one."
      }
    >
      <form onSubmit={submit} noValidate className="set-form">
        <Field label="Current password" name="pw-current" type="password" autoComplete="current-password" value={form.current} onChange={set("current")} error={errors.current} />
        <Field label="New password" name="pw-next" type="password" autoComplete="new-password" value={form.next} onChange={set("next")} error={errors.next} />
        <Field
          label="Repeat the new password"
          name="pw-confirm"
          type="password"
          autoComplete="new-password"
          value={form.confirm}
          onChange={set("confirm")}
          error={errors.confirm}
        />
        <div className="panel-actions">
          <button type="submit" className="btn btn-small">
            Change password
          </button>
          {done && (
            <span className="saved-note" role="status">
              Password changed
            </span>
          )}
        </div>
      </form>
    </Section>
  );
}

function DeleteAccount({ account }: { account: Account }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <Section title="Delete the account">
      <div className="panel panel-danger">
        {!open ? (
          <>
            <p className="panel-lede">
              Deletes your account, every app with its keys and contracts, and your team's invitations. {HOSTED && "A paid plan ends now, with a last invoice for what was used. "}
              This can't be undone.
            </p>
            <button type="button" className="btn btn-quiet btn-small" onClick={() => setOpen(true)}>
              Delete account…
            </button>
          </>
        ) : (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const r = await deleteAccount(account.id, typed);
              if (r.ok) navigate("/");
              else setError(r.errors.confirm ?? "Couldn't delete the account.");
            }}
          >
            <Field
              label={`Type ${account.email} to confirm`}
              name="delete-account"
              autoComplete="off"
              value={typed}
              onChange={(v) => {
                setTyped(v);
                setError(null);
              }}
              error={error ?? undefined}
            />
            <div className="panel-actions">
              <button type="submit" className="btn btn-danger btn-small">
                Delete my account
              </button>
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  setOpen(false);
                  setTyped("");
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
      </div>
    </Section>
  );
}
