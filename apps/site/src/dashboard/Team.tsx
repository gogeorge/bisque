import { type FormEvent, useState } from "react";
import { type Account, type Member, TEAM_ABILITIES, TEAM_ROLES, teamOf } from "../account";
import { HOSTED, inviteMember, removeMember, setMemberRole, useCan, useHosted } from "../backend";
import { Field } from "../pages/Auth";
import { usePageTitle } from "../usePageTitle";
import { DashNav, Section, when } from "./ui";

const ABILITIES = TEAM_ABILITIES.filter((a) => HOSTED || !("hosted" in a));
const INVITABLE = TEAM_ROLES.filter((r) => r.value !== "owner");

export function Team({ account }: { account: Account }) {
  usePageTitle("Team");
  const hosted = useHosted();
  const can = useCan()("team");
  const owner = hosted?.owner ?? { name: account.name, email: account.email, you: true };
  const members = teamOf(account.id);
  const [form, setForm] = useState<{ email: string; name: string; role: Member["role"] }>({ email: "", name: "", role: "developer" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [sent, setSent] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = await inviteMember(account.id, form);
    if (r.ok) {
      setSent(r.value.email);
      setErrors({});
      setForm({ email: "", name: "", role: form.role });
    } else {
      setSent(null);
      setErrors(r.errors);
      requestAnimationFrame(() => document.getElementById("invite-email")?.focus());
    }
  };

  return (
    <div className="wrap dash">
      <header className="dash-head">
        <div>
          <p className="eyebrow">{account.company}</p>
          <h1>Team</h1>
        </div>
      </header>
      <DashNav current="team" />
      <div className="set-stack">
        <Section title="People" lede="The people who build and run your integration. Your app's own users and their roles are set per app, under Permissions.">
          <table className="team-table">
            <thead>
              <tr>
                <th scope="col">Person</th>
                <th scope="col">Role</th>
                <th scope="col">Status</th>
                <th scope="col">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <strong>{owner.name}</strong> {owner.you && <span className="cf-hint">(you)</span>}
                  <br />
                  <span className="cf-hint">{owner.email}</span>
                </td>
                <td>Owner</td>
                <td>Active</td>
                <td />
              </tr>
              {members.map((m) => (
                <tr key={m.id}>
                  <td>
                    <strong>{m.name || m.email}</strong>
                    {m.name && (
                      <>
                        <br />
                        <span className="cf-hint">{m.email}</span>
                      </>
                    )}
                  </td>
                  <td>
                    <label className="visually-hidden" htmlFor={`role-${m.id}`}>
                      Role for {m.name || m.email}
                    </label>
                    <select
                      id={`role-${m.id}`}
                      className="team-role"
                      value={m.role}
                      disabled={!can}
                      onChange={(e) => setMemberRole(account.id, m.id, e.target.value as Member["role"])}
                    >
                      {INVITABLE.map((r) => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    {m.status === "active" ? "Joined" : "Invited"} <span className="cf-hint">{when(m.invitedAt)}</span>
                  </td>
                  <td>
                    {!can && m.email !== account.email ? null : removing === m.id ? (
                      <span className="panel-actions">
                        <button type="button" className="btn btn-danger btn-small" onClick={() => removeMember(account.id, m.id)}>
                          Remove
                        </button>
                        <button type="button" className="link-button" onClick={() => setRemoving(null)}>
                          Cancel
                        </button>
                      </span>
                    ) : (
                      <button type="button" className="cf-remove" onClick={() => setRemoving(m.id)}>
                        {m.email === account.email ? "Leave the team" : `Remove ${m.name || m.email}`}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        {can && (
          <Section
            title="Invite someone"
            lede={HOSTED ? "We send them a link that works for seven days." : "In this preview no email is sent: the invitation is kept here, in this browser."}
          >
            <form className="invite" onSubmit={submit} noValidate>
              <Field
                label="Email"
                name="invite-email"
                type="email"
                autoComplete="off"
                value={form.email}
                onChange={(v) => setForm((f) => ({ ...f, email: v }))}
                error={errors.email}
              />
              <Field label="Name (optional)" name="invite-name" autoComplete="off" value={form.name} onChange={(v) => setForm((f) => ({ ...f, name: v }))} />
              <div className="field">
                <label htmlFor="invite-role">Role</label>
                <select id="invite-role" value={form.role} aria-describedby="invite-role-h" onChange={(e) => setForm((f) => ({ ...f, role: e.target.value as Member["role"] }))}>
                  {INVITABLE.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </select>
                <p className="field-hint" id="invite-role-h">
                  {INVITABLE.find((r) => r.value === form.role)?.describe}
                </p>
              </div>
              <button type="submit" className="btn">
                Send invitation
              </button>
              {sent && (
                <p className="saved-note" role="status">
                  Invited {sent}.
                </p>
              )}
            </form>
          </Section>
        )}

        <Section title="What each role can do">
          <div className="matrix-wrap">
            <table className="matrix">
              <thead>
                <tr>
                  <th scope="col">
                    <span className="visually-hidden">Ability</span>
                  </th>
                  {TEAM_ROLES.map((r) => (
                    <th key={r.value} scope="col">
                      {r.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ABILITIES.map((a) => (
                  <tr key={a.id}>
                    <th scope="row">{a.label}</th>
                    {TEAM_ROLES.map((r) => {
                      const yes = (a.roles as readonly string[]).includes(r.value);
                      return (
                        <td key={r.value} data-yes={yes ? "" : undefined}>
                          <span aria-hidden="true">{yes ? "✓" : "–"}</span>
                          <span className="visually-hidden">{yes ? "Yes" : "No"}</span>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="cf-hint">Only a person can sign a review sheet. A coding agent can draft a contract, but its changes wait for someone with the right to sign.</p>
        </Section>
      </div>
    </div>
  );
}
