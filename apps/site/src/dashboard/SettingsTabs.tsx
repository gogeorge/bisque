import { useId } from "react";
import { MODEL_OPTIONS, PRODUCT, type ModelOption } from "@bisquejs/core";
import { type AppSettings, DEFAULT_LIMITS, PROVIDERS, type Provider } from "../account";
import { HOSTED, updateSettings, useHosted } from "../backend";
import { automatable, buildContract, CHANNELS, emptyModel, extrasCode, NAME, type RoleModel } from "../builder/model";
import { Callout } from "../builder/steps";
import { Link } from "../router";
import type { AppCtx } from "./AppPage";
import { appExtras, conductorCode, envFile, tokenRouteCode } from "./config";
import { CodePanel, NumberField, SaveBar, Section, Switch, useDraft } from "./ui";

type Edit = (change: (s: AppSettings) => void) => void;

/** Problems with a draft, including the real `defineBisque`'s, so nothing invalid is saved. */
function draftProblem(ctx: AppCtx, s: AppSettings): string | null {
  const names = s.roles.map((r) => r.name.trim());
  if (!names.length) return "Keep at least one role.";
  const bad = names.find((n) => !NAME.test(n));
  if (bad !== undefined) return `Role names are lowercase letters, digits and _, like member${bad ? ` (not "${bad}")` : ""}.`;
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup) return `Two roles are called ${dup}.`;
  if (s.features.automations && !s.automations.channels.length) return "Automations need at least one channel.";
  if (!s.providers.length) return "Use at least one model provider.";
  if (s.providers.some((p) => !s.models[p].trim())) return "Name a model for each provider you use.";
  if (ctx.app.contract) {
    const b = buildContract(ctx.app.contract.model, appExtras(s));
    if (!b.ok) return `The contract wouldn't be valid: ${b.message}`;
  }
  return null;
}

function useSettings(ctx: AppCtx, what: string) {
  const { draft, setDraft, dirty, reset } = useDraft(ctx.app.settings);
  const edit: Edit = (change) =>
    setDraft((s) => {
      const next = structuredClone(s);
      change(next);
      return next;
    });
  const problem = draftProblem(ctx, draft);
  const changesContract = JSON.stringify(appExtras(draft)) !== JSON.stringify(appExtras(ctx.app.settings));
  const save = () => {
    if (!problem) void updateSettings(ctx.account.id, ctx.app.id, draft, what);
  };
  return { draft, edit, dirty, reset, problem, save, changesContract };
}

function ContractNote({ ctx, changes }: { ctx: AppCtx; changes: boolean }) {
  if (!changes || !ctx.app.contract) return null;
  return <Callout tone="info">These changes change the contract, so its review will need signing again before the next push.</Callout>;
}

const snippet = (ctx: AppCtx, s: AppSettings) => {
  const lines = extrasCode(ctx.app.contract?.model ?? emptyModel(), appExtras(s));
  return [`// ${PRODUCT.configFile}, inside defineBisque({ … })`, ...(lines.length ? lines.map((l) => l.slice(2)) : ["// nothing extra: every role may use everything"])].join(
    "\n",
  );
};

// ── Permissions ───────────────────────────────────────────────────────────

function Pick({
  legend,
  all,
  none,
  options,
  value,
  onChange,
}: {
  legend: string;
  all: string;
  none?: string;
  options: string[];
  value: "*" | string[];
  onChange: (v: "*" | string[]) => void;
}) {
  const id = useId();
  const mode = value === "*" ? "all" : value.length === 0 && none ? "none" : "some";
  return (
    <fieldset className="pick">
      <legend>{legend}</legend>
      <div className="pick-modes">
        <label>
          <input type="radio" name={id} checked={mode === "all"} onChange={() => onChange("*")} /> {all}
        </label>
        {options.length > 0 && (
          <label>
            <input type="radio" name={id} checked={mode === "some"} onChange={() => onChange(options.slice(0, 1))} /> Only some
          </label>
        )}
        {none && (
          <label>
            <input type="radio" name={id} checked={mode === "none"} onChange={() => onChange([])} /> {none}
          </label>
        )}
      </div>
      {mode === "some" && (
        <div className="cf-checks pick-items">
          {options.map((o) => (
            <label key={o} className="cf-check">
              <input
                type="checkbox"
                checked={value !== "*" && value.includes(o)}
                onChange={(e) => value !== "*" && onChange(e.target.checked ? [...value, o] : value.filter((x) => x !== o))}
              />
              <code>{o}</code>
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}

export function PermissionsTab(ctx: AppCtx) {
  const { draft, edit, dirty, reset, problem, save, changesContract } = useSettings(ctx, "Changed permissions");
  const model = ctx.app.contract?.model;
  const resources = model?.resources.map((r) => r.name) ?? [];
  const intents = draft.features.actions ? (model?.intents.map((i) => i.name) ?? []) : [];
  const production = draft.environment === "production";
  const autoRoles = draft.automations.roles;
  const setRole = (i: number, change: (r: RoleModel) => void) => edit((s) => change(s.roles[i]));

  return (
    <div className="set-stack">
      <ContractNote ctx={ctx} changes={changesContract} />
      <div className="set-cols">
        <div className="set-stack">
          <Section
            title="Roles in your app"
            lede={
              <>
                Your users' roles, as your token route sends them. Each role sees only what you allow here, on top of your own access rules. A token with a role not listed here
                can't use views.
              </>
            }
          >
            {!model && (
              <p className="cf-hint">
                <Link to={`/dashboard/apps/${ctx.app.id}/contract`}>Add a contract</Link> to allow single resources and actions.
              </p>
            )}
            <ul className="cf-list">
              {draft.roles.map((r, i) => (
                <li key={i} className="cf-card role-card">
                  <div className="cf-card-head">
                    <div className="cf-field role-name">
                      <label htmlFor={`role-${i}`}>Role</label>
                      <input
                        id={`role-${i}`}
                        className="mono"
                        value={r.name}
                        aria-invalid={!NAME.test(r.name.trim())}
                        onChange={(e) => {
                          const old = r.name;
                          const name = e.target.value;
                          edit((s) => {
                            s.roles[i].name = name;
                            if (s.automations.roles !== "*") s.automations.roles = s.automations.roles.map((x) => (x === old ? name : x));
                          });
                        }}
                      />
                    </div>
                    {draft.roles.length > 1 && (
                      <button
                        type="button"
                        className="cf-remove"
                        onClick={() =>
                          edit((s) => {
                            s.roles.splice(i, 1);
                            if (s.automations.roles !== "*") s.automations.roles = s.automations.roles.filter((x) => x !== r.name);
                          })
                        }
                      >
                        Remove {r.name || "role"}
                      </button>
                    )}
                  </div>
                  <Pick legend="Can read" all="Every resource" none="Nothing" options={resources} value={r.reads} onChange={(v) => setRole(i, (x) => void (x.reads = v))} />
                  {draft.features.actions ? (
                    <Pick legend="Can do" all="Every action" none="No actions" options={intents} value={r.intents} onChange={(v) => setRole(i, (x) => void (x.intents = v))} />
                  ) : (
                    <p className="cf-hint">Actions are off for this app.</p>
                  )}
                  <div className="cf-checks">
                    <Switch
                      label="Workspace changes"
                      hint="Share views with the whole team with edit rights, and change the theme and labels."
                      checked={r.workspace}
                      onChange={(v) => setRole(i, (x) => void (x.workspace = v))}
                    />
                    {draft.features.automations && (
                      <Switch
                        label="Create automations"
                        checked={autoRoles === "*" || autoRoles.includes(r.name)}
                        onChange={(v) =>
                          edit((s) => {
                            const now = s.automations.roles === "*" ? s.roles.map((x) => x.name) : s.automations.roles;
                            const next = v ? [...new Set([...now, r.name])] : now.filter((x) => x !== r.name);
                            s.automations.roles = next.length === s.roles.length ? "*" : next;
                          })
                        }
                      />
                    )}
                  </div>
                </li>
              ))}
            </ul>
            <button type="button" className="btn btn-quiet btn-small" onClick={() => edit((s) => void s.roles.push({ name: "", reads: "*", intents: [], workspace: false }))}>
              Add a role
            </button>
          </Section>

          <Section title="Contract signatures">
            <Switch
              label="Require a signed review"
              hint={
                production
                  ? "Always on in production: the conductor serves a contract only when its review is signed for that exact contract."
                  : "Off lets the conductor serve unsigned contracts while you iterate. Production apps always require it."
              }
              checked={production || draft.requireSignature}
              disabled={production}
              onChange={(v) => edit((s) => void (s.requireSignature = v))}
            />
          </Section>

          <Section title="Session tokens" lede="How long a token from your token route lasts. Shorter is safer; the client fetches a new one before it expires.">
            <NumberField
              label="Token lifetime"
              suffix="minutes"
              min={1}
              max={60}
              value={draft.tokenMinutes}
              onChange={(v) => edit((s) => void (s.tokenMinutes = v))}
              hint="1 to 60. The default is 15."
            />
          </Section>
        </div>
        <CodePanel
          title="What this writes"
          files={[
            { name: PRODUCT.configFile, code: snippet(ctx, draft) },
            { name: "token route", code: tokenRouteCode({ ...ctx.app, settings: draft }) },
          ]}
        />
      </div>
      <SaveBar dirty={dirty} onSave={save} onReset={reset} blocked={problem} />
    </div>
  );
}

// ── Features ──────────────────────────────────────────────────────────────

const ZONES = [
  "UTC",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Bucharest",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
  "America/Sao_Paulo",
  "Asia/Kolkata",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
];
function zones(current: string) {
  let local = "UTC";
  try {
    local = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    // Older browsers: the list is enough.
  }
  return [...new Set([current, local, ...ZONES])].sort((a, b) => (a === "UTC" ? -1 : b === "UTC" ? 1 : a.localeCompare(b)));
}

export function FeaturesTab(ctx: AppCtx) {
  const hosted = useHosted();
  const { draft, edit, dirty, reset, problem, save, changesContract } = useSettings(ctx, "Changed features");
  const intents = ctx.app.contract?.model.intents ?? [];
  const a = draft.automations;

  return (
    <div className="set-stack">
      <ContractNote ctx={ctx} changes={changesContract} />
      <div className="set-cols">
        <div className="set-stack">
          <Section title="Views" lede="Users can always ask for views that read. These add to what views can do.">
            <div className="set-switches">
              <Switch
                label="Actions"
                hint={
                  intents.length
                    ? `Views can offer your declared actions (${intents.map((i) => i.name).join(", ")}). Off: the contract declares none, so views only read.`
                    : "Views can offer your declared actions. The contract has none yet."
                }
                checked={draft.features.actions}
                onChange={(v) => edit((s) => void (s.features.actions = v))}
              />
              <Switch
                label="Themes"
                hint="Users with workspace rights can restyle views within your theme tokens. Off: views keep your app's look."
                checked={draft.features.themes}
                onChange={(v) => edit((s) => void (s.features.themes = v))}
              />
              <Switch
                label="Automations"
                hint="Users can ask for rules your server runs on a schedule, like a Monday email of overdue invoices."
                checked={draft.features.automations}
                onChange={(v) => edit((s) => void (s.features.automations = v))}
              />
            </div>
          </Section>

          {draft.features.automations && (
            <Section
              title="Automations"
              lede={
                <>
                  Your server runs them as their owner and delivers only to that owner. <Link to="/docs/automations">How they work</Link>
                </>
              }
            >
              <div className="cf-grid">
                <div className="cf-field">
                  <label htmlFor="cadence">Scheduler runs</label>
                  <select
                    id="cadence"
                    value={a.cadence}
                    aria-describedby="cadence-h"
                    onChange={(e) => edit((s) => void (s.automations.cadence = e.target.value as "day" | "hour"))}
                  >
                    <option value="day">Once a day</option>
                    <option value="hour">Every hour</option>
                  </select>
                  <p className="cf-hint" id="cadence-h">
                    {a.cadence === "day" ? "Users pick days." : "Users pick days and hours."}
                  </p>
                </div>
                <div className="cf-field">
                  <label htmlFor="tz">Time zone</label>
                  <select id="tz" value={a.timeZone} onChange={(e) => edit((s) => void (s.automations.timeZone = e.target.value))}>
                    {zones(a.timeZone).map((z) => (
                      <option key={z} value={z}>
                        {z}
                      </option>
                    ))}
                  </select>
                </div>
                <NumberField
                  label="Most per user"
                  min={1}
                  max={200}
                  value={a.maxPerUser}
                  onChange={(v) => edit((s) => void (s.automations.maxPerUser = v))}
                  hint="The default is 20."
                />
              </div>
              <fieldset className="pick">
                <legend>Channels</legend>
                <div className="cf-checks">
                  {CHANNELS.map((c) => (
                    <label key={c.value} className="cf-check">
                      <input
                        type="checkbox"
                        checked={a.channels.includes(c.value)}
                        onChange={(e) =>
                          edit((s) => void (s.automations.channels = e.target.checked ? [...s.automations.channels, c.value] : s.automations.channels.filter((x) => x !== c.value)))
                        }
                      />
                      <span>{c.label}</span>
                      <span className="cf-hint">{c.describe}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              {draft.features.actions && intents.length > 0 && (
                <fieldset className="pick">
                  <legend>Actions an automation may run with nobody clicking</legend>
                  <div className="cf-checks">
                    {intents.map((it) => {
                      const ok = automatable(it);
                      return (
                        <label key={it.key} className="cf-check">
                          <input
                            type="checkbox"
                            disabled={!ok}
                            checked={ok && a.intents.includes(it.name)}
                            onChange={(e) =>
                              edit(
                                (s) => void (s.automations.intents = e.target.checked ? [...s.automations.intents, it.name] : s.automations.intents.filter((x) => x !== it.name)),
                              )
                            }
                          />
                          <code>{it.name}</code>
                          <span className="cf-hint">
                            {ok
                              ? "The review sheet marks this as risky."
                              : `Always needs a person: it ${it.money ? "writes money" : it.destructive ? "deletes data" : "asks first"}.`}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              )}
              <p className="cf-hint">
                Who may create them is set per role in <Link to={`/dashboard/apps/${ctx.app.id}/permissions`}>Permissions</Link>.
              </p>
            </Section>
          )}

          {HOSTED && (
            <Section title="Model" lede="Which model answers in this app. We call it for you, so you need no model key.">
              <div className="cf-field">
                <label htmlFor="model-anthropic">Model</label>
                <ModelChoice id="model-anthropic" value={draft.models.anthropic} disabled={false} onChange={(v) => edit((s) => void (s.models.anthropic = v))} />
              </div>
              <p className="cf-hint">Records never reach it: the model sees the contract, the user's words and the values you mark shareable.</p>
            </Section>
          )}
          {!HOSTED && (
            <Section title="Model" lede="The conductor tries providers in this order, and moves on only when one is down, rate-limited or missing its key.">
              <ol className="providers">
                {PROVIDERS.map((p) => {
                  const at = draft.providers.indexOf(p.value);
                  const used = at >= 0;
                  const move = (by: number) =>
                    edit((s) => {
                      const list = s.providers;
                      const i = list.indexOf(p.value);
                      const j = i + by;
                      if (i < 0 || j < 0 || j >= list.length) return;
                      [list[i], list[j]] = [list[j], list[i]];
                    });
                  return (
                    <li key={p.value} className={used ? "" : "provider-off"}>
                      <label className="cf-check">
                        <input
                          type="checkbox"
                          checked={used}
                          onChange={(e) => edit((s) => void (s.providers = e.target.checked ? [...s.providers, p.value] : s.providers.filter((x) => x !== p.value)))}
                        />
                        <span>
                          {p.label}
                          {used && <span className="cf-badge provider-rank">{at === 0 ? "first" : `then #${at + 1}`}</span>}
                        </span>
                      </label>
                      <div className="cf-field">
                        <label htmlFor={`model-${p.value}`}>Model</label>
                        {p.value === "anthropic" ? (
                          <ModelChoice id={`model-${p.value}`} value={draft.models[p.value]} disabled={!used} onChange={(v) => edit((s) => void (s.models.anthropic = v))} />
                        ) : (
                          <input
                            id={`model-${p.value}`}
                            className="mono"
                            value={draft.models[p.value]}
                            disabled={!used}
                            onChange={(e) => edit((s) => void (s.models[p.value as Provider] = e.target.value))}
                          />
                        )}
                      </div>
                      {used && draft.providers.length > 1 && (
                        <span className="provider-move">
                          <button type="button" className="btn btn-quiet btn-small" disabled={at === 0} onClick={() => move(-1)} aria-label={`Move ${p.label} up`}>
                            ↑
                          </button>
                          <button
                            type="button"
                            className="btn btn-quiet btn-small"
                            disabled={at === draft.providers.length - 1}
                            onClick={() => move(1)}
                            aria-label={`Move ${p.label} down`}
                          >
                            ↓
                          </button>
                        </span>
                      )}
                    </li>
                  );
                })}
              </ol>
              <p className="cf-hint">Records never reach any of them: the model sees the contract, the user's words and the values you mark shareable.</p>
            </Section>
          )}
        </div>
        <CodePanel
          title="What this writes"
          files={[
            { name: PRODUCT.configFile, code: snippet(ctx, draft) },
            ...(HOSTED ? [] : [{ name: "conductor route", code: conductorCode({ ...ctx.app, settings: draft }) }]),
            { name: ".env", code: envFile({ ...ctx.app, settings: draft }, hosted?.conductorUrl) },
          ]}
        />
      </div>
      <SaveBar dirty={dirty} onSave={save} onReset={reset} blocked={problem} />
    </div>
  );
}

// ── Limits ────────────────────────────────────────────────────────────────

export function LimitsTab(ctx: AppCtx) {
  const hosted = useHosted();
  const { draft, edit, dirty, reset, problem, save } = useSettings(ctx, "Changed limits");
  const l = draft.limits;
  const isDefault = JSON.stringify(l) === JSON.stringify(DEFAULT_LIMITS);
  return (
    <div className="set-stack">
      <div className="set-cols">
        <Section
          title="Limits"
          lede={
            <>
              Checked before any model call. A request over a limit gets a 429 with <code>Retry-After</code>, and the composer tells the user when to try again.
            </>
          }
        >
          <div className="cf-grid">
            <NumberField
              label="Requests a minute, per user"
              min={1}
              max={1000}
              value={l.userPerMinute}
              onChange={(v) => edit((s) => void (s.limits.userPerMinute = v))}
              hint={`The default is ${DEFAULT_LIMITS.userPerMinute}.`}
            />
            <NumberField
              label="Requests a minute, per tenant"
              min={1}
              max={10000}
              value={l.tenantPerMinute}
              onChange={(v) => edit((s) => void (s.limits.tenantPerMinute = v))}
              hint={`The default is ${DEFAULT_LIMITS.tenantPerMinute}. A tenant is one of your customers' workspaces.`}
            />
            <NumberField
              label="Model tokens a day, per tenant"
              min={1000}
              max={1_000_000_000}
              value={l.tokensPerDay}
              onChange={(v) => edit((s) => void (s.limits.tokensPerDay = v))}
              hint={`The default is ${DEFAULT_LIMITS.tokensPerDay.toLocaleString("en")}. Counted per UTC day.`}
            />
          </div>
          {!isDefault && (
            <button type="button" className="link-button" onClick={() => edit((s) => void (s.limits = { ...DEFAULT_LIMITS }))}>
              Reset to the defaults
            </button>
          )}
          {l.userPerMinute > l.tenantPerMinute && (
            <Callout tone="info">One user can never go past the tenant's limit, so the per-user limit is effectively {l.tenantPerMinute}.</Callout>
          )}
          {!HOSTED && (
            <p className="cf-hint">
              The built-in limiter counts per process. To limit across instances, give the conductor a shared <code>Limiter</code>.{" "}
              <Link to="/docs/operations">More on limits</Link>
            </p>
          )}
        </Section>
        <CodePanel
          title="What this writes"
          files={[
            { name: ".env", code: envFile({ ...ctx.app, settings: draft }, hosted?.conductorUrl) },
            ...(HOSTED ? [] : [{ name: "conductor route", code: conductorCode({ ...ctx.app, settings: draft }) }]),
          ]}
        />
      </div>
      <SaveBar dirty={dirty} onSave={save} onReset={reset} blocked={problem} />
    </div>
  );
}

const usd = (n: number) => `$${n < 1 ? n.toFixed(2) : n}`;

/** One choice per price, and room for any other model id. */
function ModelChoice({ id, value, disabled, onChange }: { id: string; value: string; disabled: boolean; onChange: (v: string) => void }) {
  const allowed = useHosted()?.billing.plan?.models;
  const known: ModelOption | undefined = MODEL_OPTIONS.find((o) => o.id === value);
  const long = known?.longPrompt;
  return (
    <>
      <select id={id} value={known ? value : "other"} disabled={disabled} onChange={(e) => onChange(e.target.value === "other" ? "" : e.target.value)}>
        {MODEL_OPTIONS.map((o) => (
          <option key={o.id} value={o.id} disabled={!!allowed && !allowed.includes(o.id)}>
            {o.label}: {usd(o.price.input)} in, {usd(o.price.output)} out
          </option>
        ))}
        {!HOSTED && <option value="other">Another model id</option>}
      </select>
      {!known && <input className="mono" aria-label="Model id" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />}
      <span className="cf-hint">
        {known ? `${known.describe} ` : ""}US dollars per million tokens at Anthropic's list price.
        {long && ` Requests over ${long.over.toLocaleString("en")} tokens cost ${usd(long.price.input)} in, ${usd(long.price.output)} out.`}
      </span>
    </>
  );
}
