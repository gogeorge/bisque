import { type FormEvent, useEffect, useState } from "react";
import { currentAccount, passwordStrength, safeNext } from "../account";
import { HOSTED, logIn, signUp } from "../backend";
import { Link, navigate, useLocation } from "../router";
import { usePageTitle } from "../usePageTitle";

type FieldProps = { label: string; name: string; type?: string; autoComplete: string; error?: string; hint?: string; value: string; onChange: (v: string) => void };

export function Field({ label, name, type = "text", autoComplete, error, hint, value, onChange }: FieldProps) {
  const describedBy = [error && `${name}-error`, hint && `${name}-hint`].filter(Boolean).join(" ") || undefined;
  return (
    <div className="field">
      <label htmlFor={name}>{label}</label>
      <input
        id={name}
        name={name}
        type={type}
        autoComplete={autoComplete}
        value={value}
        aria-invalid={!!error}
        aria-describedby={describedBy}
        onChange={(e) => onChange(e.target.value)}
      />
      {hint && (
        <p className="field-hint" id={`${name}-hint`}>
          {hint}
        </p>
      )}
      {error && (
        <p className="field-error" id={`${name}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}

const PASSWORD_NOTE = HOSTED ? undefined : "This is a simulation: your password is only checked here, then discarded. Don't use a real one.";

function useRedirectIfSignedIn(next: string) {
  useEffect(() => {
    if (currentAccount()) navigate(next, { replace: true });
  }, [next]);
}

/** Moves focus to the first field with an error, so it's announced and easy to fix. */
function focusFirstError(errors: Record<string, string>) {
  const first = Object.keys(errors)[0];
  if (first) requestAnimationFrame(() => document.getElementById(first)?.focus());
}

export function SignUp() {
  usePageTitle("Sign up");
  const next = safeNext(useLocation().searchParams.get("next"));
  useRedirectIfSignedIn(next);
  const [form, setForm] = useState({ name: "", email: "", company: "", password: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [showPassword, setShowPassword] = useState(false);
  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  const strength = passwordStrength(form.password);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = await signUp(form);
    if (r.ok) navigate(next);
    else {
      setErrors(r.errors);
      focusFirstError(r.errors);
    }
  };

  return (
    <div className="auth">
      <h1>Create your account</h1>
      <p className="auth-lede">Set up an app and follow the steps to add it to your product.</p>
      <form onSubmit={submit} noValidate>
        <Field label="Your name" name="name" autoComplete="name" value={form.name} onChange={set("name")} error={errors.name} />
        <Field label="Work email" name="email" type="email" autoComplete="email" value={form.email} onChange={set("email")} error={errors.email} />
        <Field label="Company or project" name="company" autoComplete="organization" value={form.company} onChange={set("company")} error={errors.company} />
        <Field
          label="Password"
          name="password"
          type={showPassword ? "text" : "password"}
          autoComplete="new-password"
          value={form.password}
          onChange={set("password")}
          error={errors.password}
          hint={PASSWORD_NOTE}
        />
        <div className="pw-extra">
          <label className="cf-check">
            <input type="checkbox" checked={showPassword} onChange={(e) => setShowPassword(e.target.checked)} />
            Show password
          </label>
          {form.password && (
            <p className="pw-meter" data-score={strength.score} aria-live="polite">
              <span className="pw-bar" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
              {strength.label}
            </p>
          )}
        </div>
        <button type="submit" className="btn btn-wide">
          Create account
        </button>
      </form>
      <p className="auth-switch">
        Already have an account? <Link to={`/login${next === "/dashboard" ? "" : `?next=${encodeURIComponent(next)}`}`}>Log in</Link>
      </p>
    </div>
  );
}

export function LogIn() {
  usePageTitle("Log in");
  const next = safeNext(useLocation().searchParams.get("next"));
  useRedirectIfSignedIn(next);
  const [form, setForm] = useState({ email: "", password: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = await logIn(form);
    if (r.ok) navigate(next);
    else {
      setErrors(r.errors);
      focusFirstError(r.errors);
    }
  };

  return (
    <div className="auth">
      <h1>Log in</h1>
      {!HOSTED && <p className="auth-lede">Accounts only exist in the browser you created them in.</p>}
      <form onSubmit={submit} noValidate>
        <Field label="Email" name="email" type="email" autoComplete="email" value={form.email} onChange={set("email")} error={errors.email} />
        <Field
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          value={form.password}
          onChange={set("password")}
          error={errors.password}
          hint={HOSTED ? undefined : "This is a simulation: any password works for an existing account."}
        />
        <button type="submit" className="btn btn-wide">
          Log in
        </button>
      </form>
      {HOSTED && (
        <p className="auth-switch">
          <Link to="/forgot">Forgot your password?</Link>
        </p>
      )}
      <p className="auth-switch">
        New here? <Link to={`/signup${next === "/dashboard" ? "" : `?next=${encodeURIComponent(next)}`}`}>Create an account</Link>
      </p>
    </div>
  );
}
