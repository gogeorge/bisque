import { type ReactNode, useEffect, useId, useState } from "react";
import { contractHash, type ContractManifest } from "@bisquejs/contract";
import { CopyButton } from "../Copy";
import { resendVerification, switchTeam, useHosted } from "../backend";
import { Link, navigate } from "../router";

/** A labelled on/off switch. It's a checkbox underneath, so forms and screen readers treat it as one. */
export function Switch({ label, hint, checked, onChange, disabled }: { label: string; hint?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="sw">
      <input
        id={id}
        type="checkbox"
        role="switch"
        aria-checked={checked}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        aria-describedby={hint ? `${id}-h` : undefined}
      />
      <label htmlFor={id}>{label}</label>
      {hint && (
        <p className="sw-hint" id={`${id}-h`}>
          {hint}
        </p>
      )}
    </div>
  );
}

export function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  hint,
  suffix,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step?: number;
  hint?: string;
  suffix?: string;
}) {
  const id = useId();
  const [raw, setRaw] = useState(String(value));
  useEffect(() => setRaw(String(value)), [value]);
  const n = Number(raw);
  const bad = raw.trim() === "" || !Number.isInteger(n) || n < min || n > max;
  return (
    <div className="cf-field set-num">
      <label htmlFor={id}>{label}</label>
      <div className="set-num-row">
        <input
          id={id}
          inputMode="numeric"
          value={raw}
          aria-invalid={bad}
          aria-describedby={`${id}-h`}
          onChange={(e) => {
            setRaw(e.target.value);
            const v = Number(e.target.value);
            if (e.target.value.trim() !== "" && Number.isInteger(v) && v >= min && v <= max) onChange(v);
          }}
          onBlur={() => bad && setRaw(String(value))}
          step={step}
        />
        {suffix && <span className="set-suffix">{suffix}</span>}
      </div>
      <p className={bad ? "cf-issue" : "cf-hint"} id={`${id}-h`}>
        {bad ? `A whole number from ${min.toLocaleString("en")} to ${max.toLocaleString("en")}.` : hint}
      </p>
    </div>
  );
}

export function Section({ title, lede, children, id }: { title: string; lede?: ReactNode; children: ReactNode; id?: string }) {
  const h = useId();
  return (
    <section className="set-section" aria-labelledby={h} id={id}>
      <header>
        <h2 id={h}>{title}</h2>
        {lede && <p className="panel-lede">{lede}</p>}
      </header>
      {children}
    </section>
  );
}

/** Generated code, dark, with a copy button: what the settings beside it write. */
export function CodePanel({ title, note, files }: { title: string; note?: ReactNode; files: { name: string; code: string }[] }) {
  const [open, setOpen] = useState(0);
  const file = files[Math.min(open, files.length - 1)];
  return (
    <aside className="code-panel" aria-label={title}>
      <header className="demo-side-head">
        <p className="eyebrow">{title}</p>
        {file && <CopyButton text={file.code} className="wt-copy" />}
      </header>
      {files.length > 1 && (
        // biome-ignore lint/a11y/useSemanticElements: a set of toggle buttons, not a form.
        <div className="demo-tabs" role="group" aria-label="Choose a file">
          {files.map((f, i) => (
            <button key={f.name} type="button" aria-pressed={i === open} onClick={() => setOpen(i)}>
              {f.name}
            </button>
          ))}
        </div>
      )}
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, so the keyboard has to be able to reach it. */}
      <pre className="demo-json wt-code" tabIndex={0}>
        {file?.code}
      </pre>
      {note && <p className="demo-note">{note}</p>}
    </aside>
  );
}

/** A draft of a settings object, with whether it differs from what's saved. */
export function useDraft<T>(saved: T) {
  const savedKey = JSON.stringify(saved);
  const [draft, setDraft] = useState<T>(saved);
  // biome-ignore lint/correctness/useExhaustiveDependencies: savedKey is the saved value; a save elsewhere resets the draft.
  useEffect(() => setDraft(saved), [savedKey]);
  const dirty = JSON.stringify(draft) !== savedKey;
  return { draft, setDraft, dirty, reset: () => setDraft(saved) };
}

/** Save and discard, kept in view while there are changes. */
export function SaveBar({ dirty, onSave, onReset, blocked }: { dirty: boolean; onSave: () => void; onReset: () => void; blocked?: string | null }) {
  if (!dirty) return null;
  return (
    <section className="save-bar" aria-label="Unsaved changes">
      <p>{blocked ? <span className="cf-issue">{blocked}</span> : "You have unsaved changes."}</p>
      <div className="panel-actions">
        <button type="button" className="btn btn-quiet btn-small" onClick={onReset}>
          Discard
        </button>
        <button type="button" className="btn btn-small" onClick={onSave} disabled={!!blocked}>
          Save changes
        </button>
      </div>
    </section>
  );
}

/** The contract's hash, computed in the browser like the CLI does. */
export function useHash(manifest: ContractManifest | null) {
  const [hash, setHash] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setHash(null);
    if (manifest) void contractHash(manifest).then((h) => live && setHash(h));
    return () => void (live = false);
  }, [manifest]);
  return hash;
}

export const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** Apps, Team and Account: the dashboard's own sections. */
export function DashNav({ current }: { current: "apps" | "team" | "account" | "billing" }) {
  const hosted = useHosted();
  const items = [
    { id: "apps", to: "/dashboard", label: "Apps" },
    { id: "team", to: "/dashboard/team", label: "Team" },
    ...(hosted ? ([{ id: "billing", to: "/dashboard/billing", label: "Billing" }] as const) : []),
    { id: "account", to: "/dashboard/account", label: "Account" },
  ] as const;
  const nav = (
    <nav className="dash-tabs dash-nav" aria-label="Dashboard">
      <ul>
        {items.map((i) => (
          <li key={i.id}>
            <Link to={i.to} aria-current={i.id === current ? "page" : undefined}>
              {i.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
  if (!hosted) return nav;
  return (
    <>
      {hosted.teams.length > 1 && (
        <p className="team-switch">
          <label htmlFor="team-switch">Team</label>
          <select
            id="team-switch"
            value={hosted.team}
            onChange={async (e) => {
              await switchTeam(e.target.value);
              navigate("/dashboard");
            }}
          >
            {hosted.teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.role})
              </option>
            ))}
          </select>
        </p>
      )}
      {!hosted.verified && <VerifyNotice />}
      {nav}
    </>
  );
}

function VerifyNotice() {
  const [sent, setSent] = useState(false);
  return (
    <p className="verify-notice">
      Confirm your email address to switch on the assistant and invite people. The link is in your inbox.{" "}
      {sent ? (
        <span role="status">Sent again.</span>
      ) : (
        <button type="button" className="link-button" onClick={async () => setSent((await resendVerification()).ok)}>
          Send it again
        </button>
      )}
    </p>
  );
}
