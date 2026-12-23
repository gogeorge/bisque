import { type FormEvent, useEffect, useState } from "react";
import { useAccount } from "../account";
import { forgotPassword, joinTeam, readInvite, resetPassword, verifyEmail } from "../backend";
import { Link, navigate, useLocation } from "../router";
import { usePageTitle } from "../usePageTitle";
import { Field } from "./Auth";

/** Pages opened from emails. Each waits for a click, because mail scanners open links too and every link works once. */

const useToken = () => useLocation().searchParams.get("token") ?? "";

export function Verify() {
  usePageTitle("Confirm your email");
  const token = useToken();
  const account = useAccount();
  const [state, setState] = useState<{ email?: string; error?: string }>({});
  const confirm = async () => {
    const r = await verifyEmail(token);
    setState(r.ok ? { email: r.value } : { error: r.errors.form ?? "This link doesn't work." });
  };
  return (
    <div className="auth">
      <h1>{state.email ? "Email confirmed" : "Confirm your email"}</h1>
      {state.email ? (
        <>
          <p className="auth-lede" role="status">
            {state.email} is confirmed.
          </p>
          <Link to={account ? "/dashboard" : "/login"} className="btn btn-wide">
            {account ? "Go to the dashboard" : "Log in"}
          </Link>
        </>
      ) : (
        <button type="button" className="btn btn-wide" onClick={confirm} disabled={!token}>
          Confirm my address
        </button>
      )}
    </div>
  );
}

export function Forgot() {
  usePageTitle("Forgot your password");
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSent((await forgotPassword(email)).ok);
  };
  return (
    <div className="auth">
      <h1>Forgot your password?</h1>
      {sent ? (
        <p className="auth-lede" role="status">
          If {email} has an account, a link to choose a new password is on its way. It works for one hour.
        </p>
      ) : (
        <form onSubmit={submit} noValidate>
          <Field label="Email" name="email" type="email" autoComplete="email" value={email} onChange={setEmail} />
          <button type="submit" className="btn btn-wide" disabled={!email.trim()}>
            Send me a link
          </button>
        </form>
      )}
      <p className="auth-switch">
        <Link to="/login">Back to log in</Link>
      </p>
    </div>
  );
}

export function Reset() {
  usePageTitle("Choose a new password");
  const token = useToken();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = await resetPassword(token, password);
    if (r.ok) navigate("/dashboard");
    else setError(r.errors.password);
  };
  return (
    <div className="auth">
      <h1>Choose a new password</h1>
      <p className="auth-lede">This logs you out everywhere else.</p>
      <form onSubmit={submit} noValidate>
        <Field label="New password" name="password" type="password" autoComplete="new-password" value={password} onChange={setPassword} error={error} />
        <button type="submit" className="btn btn-wide" disabled={!token}>
          Save and log in
        </button>
      </form>
      <p className="auth-switch">
        Link expired? <Link to="/forgot">Get a new one</Link>
      </p>
    </div>
  );
}

export function Invite() {
  usePageTitle("Join a team");
  const token = useToken();
  const account = useAccount();
  const [invite, setInvite] = useState<{ email: string; role: string; team: string } | null>(null);
  useEffect(() => {
    void readInvite(token).then((r) => r.ok && setInvite(r.value));
  }, [token]);
  const next = `?next=${encodeURIComponent(`/invite?token=${token}`)}`;
  return (
    <div className="auth">
      <h1>{invite ? `Join ${invite.team}` : "Join a team"}</h1>
      {invite && (
        <>
          <p className="auth-lede">
            You're invited as {invite.role === "admin" ? "an admin" : `a ${invite.role}`}, with the address {invite.email}.
          </p>
          {account ? (
            <button type="button" className="btn btn-wide" onClick={async () => (await joinTeam(token)).ok && navigate("/dashboard")}>
              Join as {account.name}
            </button>
          ) : (
            <>
              <Link to={`/signup${next}`} className="btn btn-wide">
                Create an account
              </Link>
              <p className="auth-switch">
                Already have one? <Link to={`/login${next}`}>Log in</Link>
              </p>
            </>
          )}
        </>
      )}
    </div>
  );
}
