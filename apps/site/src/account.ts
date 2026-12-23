import { useSyncExternalStore } from "react";
import { DEFAULT_MODEL } from "@bisquejs/core";
import type { ReviewRecord } from "@bisquejs/cli/review";
import type { AutomationsModel, ContractModel, RoleModel } from "./builder/model";

/**
 * The simulated back end: accounts, sessions, teams and apps in this
 * browser's localStorage. Nothing here leaves the browser. Passwords are
 * checked for length and then dropped, never stored, so any password logs in
 * to an existing account. Replace this module to connect a real service; the
 * pages only use what it exports.
 */

export type Notifications = {
  /** An automation keeps failing or has stopped working. */
  automationAlerts: boolean;
  /** A review sheet changed and needs signing again. */
  reviewReminders: boolean;
  /** Requests, tokens and limit hits, every Monday. */
  weeklyUsage: boolean;
  productNews: boolean;
};

export type Account = {
  id: string;
  name: string;
  email: string;
  company: string;
  createdAt: string;
  notifications: Notifications;
  passwordChangedAt?: string;
};

/** Roles on this dashboard, for the people who build the app. Not the app's own users: those are in an app's Permissions. */
export const TEAM_ROLES = [
  { value: "owner", label: "Owner", describe: "Everything, including the team and deleting the account." },
  { value: "admin", label: "Admin", describe: "Everything except deleting the account." },
  { value: "developer", label: "Developer", describe: "Builds the integration: contract, settings and secret keys." },
  { value: "viewer", label: "Viewer", describe: "Reads apps and settings. Can't see secret keys." },
] as const;
export type TeamRole = (typeof TEAM_ROLES)[number]["value"];

export const TEAM_ABILITIES = [
  { id: "view", label: "See apps, settings and activity", roles: ["owner", "admin", "developer", "viewer"] },
  { id: "secret", label: "Reveal and copy secret keys", roles: ["owner", "admin", "developer"] },
  { id: "settings", label: "Change contracts, permissions, features and limits", roles: ["owner", "admin", "developer"] },
  { id: "sign", label: "Sign review sheets and push contracts", roles: ["owner", "admin"] },
  { id: "keys", label: "Rotate keys, add and delete apps", roles: ["owner", "admin"] },
  { id: "team", label: "Invite people and change their roles", roles: ["owner", "admin"] },
  { id: "account", label: "Delete the account", roles: ["owner"] },
] as const satisfies readonly { id: string; label: string; roles: readonly TeamRole[] }[];

export type Member = {
  id: string;
  /** The account whose team this is. */
  teamOf: string;
  email: string;
  name: string;
  role: Exclude<TeamRole, "owner">;
  status: "invited";
  invitedAt: string;
};

export const PROVIDERS = [
  { value: "anthropic", label: "Anthropic", model: DEFAULT_MODEL, key: "ANTHROPIC_API_KEY", className: "AnthropicProvider" },
  { value: "openai", label: "OpenAI", model: "gpt-4o-mini", key: "OPENAI_API_KEY", className: "OpenAIProvider" },
  { value: "gemini", label: "Google Gemini", model: "gemini-2.5-flash", key: "GEMINI_API_KEY", className: "GeminiProvider" },
] as const;
export type Provider = (typeof PROVIDERS)[number]["value"];

export const DEFAULT_LIMITS = { userPerMinute: 20, tenantPerMinute: 120, tokensPerDay: 5_000_000 };

export type AppSettings = {
  environment: "development" | "production";
  features: { actions: boolean; themes: boolean; automations: boolean };
  /** End-user roles in the host app. */
  roles: RoleModel[];
  automations: AutomationsModel;
  /** Serve a contract only when its review sheet is signed. Always on in production. */
  requireSignature: boolean;
  /** Session token lifetime, 1 to 60 minutes. */
  tokenMinutes: number;
  /** Providers in the order they're tried; the first answers unless it fails. */
  providers: Provider[];
  models: Record<Provider, string>;
  limits: typeof DEFAULT_LIMITS;
};

export type AttachedContract = { model: ContractModel; review: ReviewRecord | null; attachedAt: string };
export type Push = { version: string; hash: string; at: string; by: string };
export type Activity = { at: string; who: string; what: string };

export type HostApp = {
  id: string;
  name: string;
  ownerId: string;
  origins: string[];
  publishableKey: string;
  secretKey: string;
  /** Ids of the setup steps ticked off by hand. */
  done: string[];
  createdAt: string;
  settings: AppSettings;
  contract: AttachedContract | null;
  pushes: Push[];
  activity: Activity[];
};

type State = { accounts: Account[]; apps: HostApp[]; members: Member[]; session: string | null };
export type Result<T> = { ok: true; value: T } | { ok: false; errors: Record<string, string> };

const KEY = "bisque.site.v1";
const EMPTY: State = { accounts: [], apps: [], members: [], session: null };

export const defaultNotifications = (): Notifications => ({ automationAlerts: true, reviewReminders: true, weeklyUsage: false, productNews: false });

export const defaultSettings = (): AppSettings => ({
  environment: "development",
  features: { actions: true, themes: true, automations: false },
  roles: [
    { name: "owner", reads: "*", intents: "*", workspace: true },
    { name: "admin", reads: "*", intents: "*", workspace: true },
    { name: "member", reads: "*", intents: "*", workspace: false },
  ],
  automations: { cadence: "day", channels: ["email"], roles: "*", maxPerUser: 20, timeZone: "UTC", intents: [] },
  requireSignature: true,
  tokenMinutes: 15,
  providers: ["anthropic"],
  models: Object.fromEntries(PROVIDERS.map((p) => [p.value, p.model])) as Record<Provider, string>,
  limits: { ...DEFAULT_LIMITS },
});

/** Fills in what older saved data lacks, so an app made before settings existed still opens. */
function normalizeApp(a: Partial<HostApp> & Pick<HostApp, "id" | "ownerId">): HostApp {
  const d = defaultSettings();
  const s = (a.settings ?? {}) as Partial<AppSettings>;
  return {
    name: a.id,
    origins: [],
    publishableKey: "",
    secretKey: "",
    done: [],
    createdAt: new Date(0).toISOString(),
    contract: null,
    pushes: [],
    activity: [],
    ...a,
    settings: {
      ...d,
      ...s,
      features: { ...d.features, ...s.features },
      automations: { ...d.automations, ...s.automations },
      models: { ...d.models, ...s.models },
      limits: { ...d.limits, ...s.limits },
    },
  } as HostApp;
}

function load(): State {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return EMPTY;
    const s = { ...EMPTY, ...(JSON.parse(raw) as Partial<State>) };
    return {
      ...s,
      accounts: s.accounts.map((a) => ({ ...a, notifications: { ...defaultNotifications(), ...a.notifications } })),
      apps: s.apps.map(normalizeApp),
    };
  } catch {
    return EMPTY;
  }
}

let state: State | null = null;
const listeners = new Set<() => void>();
const read = () => (state ??= load());

function write(next: State) {
  state = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Private mode or a full disk: the session still works until the tab closes.
  }
  for (const l of listeners) l();
}

/** Forgets the in-memory copy, so the next read comes from storage. For tests. */
export function resetForTest() {
  state = null;
}

const randomHex = (bytes: number) => [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
const fail = (errors: Record<string, string>) => ({ ok: false as const, errors });
const normalizeEmail = (email: string) => email.trim().toLowerCase();
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const MIN_PASSWORD = 8;

/** A rough strength for the sign-up hint: length and variety, nothing cleverer. */
export function passwordStrength(pw: string): { score: 0 | 1 | 2 | 3; label: string } {
  if (pw.length < MIN_PASSWORD) return { score: 0, label: pw ? `Too short: ${MIN_PASSWORD - pw.length} more character${MIN_PASSWORD - pw.length === 1 ? "" : "s"}` : "" };
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  if (pw.length >= 14 || (pw.length >= 10 && kinds >= 3)) return { score: 3, label: "Strong" };
  if (pw.length >= 10 || kinds >= 3) return { score: 2, label: "Good" };
  return { score: 1, label: "Weak: longer is better" };
}

export function signUp(input: { name: string; email: string; company: string; password: string; terms?: boolean }): Result<Account> {
  const email = normalizeEmail(input.email);
  const errors: Record<string, string> = {};
  if (!input.name.trim()) errors.name = "Enter your name.";
  if (!EMAIL.test(email)) errors.email = "Enter an email address like you@company.com.";
  else if (read().accounts.some((a) => a.email === email)) errors.email = "There is already an account with this email. Log in instead.";
  if (!input.company.trim()) errors.company = "Enter your company or project.";
  if (input.password.length < MIN_PASSWORD) errors.password = `Use at least ${MIN_PASSWORD} characters.`;
  if (input.terms === false) errors.terms = "Tick this to continue.";
  if (Object.keys(errors).length) return fail(errors);
  const account: Account = {
    id: `acct_${randomHex(6)}`,
    name: input.name.trim(),
    email,
    company: input.company.trim(),
    createdAt: new Date().toISOString(),
    notifications: defaultNotifications(),
  };
  write({ ...read(), accounts: [...read().accounts, account], session: account.id });
  return { ok: true, value: account };
}

export function logIn(input: { email: string; password: string }): Result<Account> {
  const account = read().accounts.find((a) => a.email === normalizeEmail(input.email));
  if (!input.password) return fail({ password: "Enter your password." });
  if (!account) return fail({ email: "No account in this browser uses that email." });
  write({ ...read(), session: account.id });
  return { ok: true, value: account };
}

export function logOut() {
  write({ ...read(), session: null });
}

// ── Account settings ──────────────────────────────────────────────────────

export function updateProfile(accountId: string, input: { name: string; email: string; company: string }): Result<Account> {
  const email = normalizeEmail(input.email);
  const errors: Record<string, string> = {};
  if (!input.name.trim()) errors.name = "Enter your name.";
  if (!EMAIL.test(email)) errors.email = "Enter an email address like you@company.com.";
  else if (read().accounts.some((a) => a.email === email && a.id !== accountId)) errors.email = "Another account in this browser uses this email.";
  else if (read().members.some((m) => m.teamOf === accountId && m.email === email)) errors.email = "Someone on your team was invited with this email.";
  if (!input.company.trim()) errors.company = "Enter your company or project.";
  if (Object.keys(errors).length) return fail(errors);
  let updated: Account | null = null;
  write({
    ...read(),
    accounts: read().accounts.map((a) => (a.id === accountId ? (updated = { ...a, name: input.name.trim(), email, company: input.company.trim() }) : a)),
  });
  return updated ? { ok: true, value: updated } : fail({ name: "No such account." });
}

/** Simulated: checks the shape of the change, records when, and stores no password. */
export function changePassword(accountId: string, input: { current: string; next: string; confirm: string }): Result<string> {
  const errors: Record<string, string> = {};
  if (!input.current) errors.current = "Enter your current password.";
  if (input.next.length < MIN_PASSWORD) errors.next = `Use at least ${MIN_PASSWORD} characters.`;
  else if (input.next === input.current) errors.next = "Choose a password you aren't using now.";
  if (input.confirm !== input.next) errors.confirm = "This doesn't match the new password.";
  if (Object.keys(errors).length) return fail(errors);
  const at = new Date().toISOString();
  write({ ...read(), accounts: read().accounts.map((a) => (a.id === accountId ? { ...a, passwordChangedAt: at } : a)) });
  return { ok: true, value: at };
}

export function setNotifications(accountId: string, notifications: Notifications) {
  write({ ...read(), accounts: read().accounts.map((a) => (a.id === accountId ? { ...a, notifications } : a)) });
}

/** Everything this browser holds for an account, as the account's owner would download it. No passwords exist to include. */
export function exportAccount(accountId: string) {
  const s = read();
  return {
    exportedAt: new Date().toISOString(),
    account: s.accounts.find((a) => a.id === accountId) ?? null,
    team: s.members.filter((m) => m.teamOf === accountId),
    apps: s.apps.filter((a) => a.ownerId === accountId),
  };
}

export function deleteAccount(accountId: string, confirmEmail: string): Result<null> {
  const account = read().accounts.find((a) => a.id === accountId);
  if (!account) return fail({ confirm: "No such account." });
  if (normalizeEmail(confirmEmail) !== account.email) return fail({ confirm: `Type ${account.email} to confirm.` });
  const s = read();
  write({
    accounts: s.accounts.filter((a) => a.id !== accountId),
    apps: s.apps.filter((a) => a.ownerId !== accountId),
    members: s.members.filter((m) => m.teamOf !== accountId),
    session: s.session === accountId ? null : s.session,
  });
  return { ok: true, value: null };
}

// ── Team ──────────────────────────────────────────────────────────────────

export const teamOf = (accountId: string) => read().members.filter((m) => m.teamOf === accountId);

export function inviteMember(accountId: string, input: { email: string; name: string; role: Member["role"] }): Result<Member> {
  const email = normalizeEmail(input.email);
  const owner = read().accounts.find((a) => a.id === accountId);
  const errors: Record<string, string> = {};
  if (!EMAIL.test(email)) errors.email = "Enter an email address like them@company.com.";
  else if (owner?.email === email) errors.email = "That's you. You're already the owner.";
  else if (teamOf(accountId).some((m) => m.email === email)) errors.email = "This person is already invited.";
  if (!TEAM_ROLES.some((r) => r.value !== "owner" && r.value === (input.role as string))) errors.role = "Choose a role.";
  if (Object.keys(errors).length) return fail(errors);
  const member: Member = { id: `mem_${randomHex(5)}`, teamOf: accountId, email, name: input.name.trim(), role: input.role, status: "invited", invitedAt: new Date().toISOString() };
  write({ ...read(), members: [...read().members, member] });
  return { ok: true, value: member };
}

export function setMemberRole(accountId: string, memberId: string, role: Member["role"]) {
  write({ ...read(), members: read().members.map((m) => (m.teamOf === accountId && m.id === memberId ? { ...m, role } : m)) });
}

export function removeMember(accountId: string, memberId: string) {
  write({ ...read(), members: read().members.filter((m) => !(m.teamOf === accountId && m.id === memberId)) });
}

// ── Apps ──────────────────────────────────────────────────────────────────

export const slugify = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

/** One origin per line or comma. Plain http is only accepted for localhost. */
export function parseOrigins(text: string): { origins: string[]; bad: string[] } {
  const origins: string[] = [];
  const bad: string[] = [];
  for (const entry of text.split(/[\s,]+/).filter(Boolean)) {
    try {
      const u = new URL(entry);
      const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
      if (u.origin === "null" || u.origin !== entry.replace(/\/$/, "") || (u.protocol !== "https:" && !(u.protocol === "http:" && local))) bad.push(entry);
      else if (!origins.includes(u.origin)) origins.push(u.origin);
    } catch {
      bad.push(entry);
    }
  }
  return { origins, bad };
}

const originErrors = (text: string, environment: AppSettings["environment"]) => {
  const { origins, bad } = parseOrigins(text);
  if (bad.length) return { origins, error: `Not a valid origin: ${bad.join(", ")}. Use https://app.example.com, or http://localhost:3000 for development.` };
  if (!origins.length) return { origins, error: "Add at least one origin, such as http://localhost:3000." };
  const local = origins.filter((o) => o.startsWith("http://"));
  if (environment === "production" && local.length) return { origins, error: `A production app only accepts https origins. Remove ${local.join(", ")}.` };
  return { origins, error: null };
};

const newKeys = () => ({ publishableKey: `pk_fake_${randomHex(12)}`, secretKey: `sk_fake_${randomHex(24)}` });
const actor = (accountId: string) => read().accounts.find((a) => a.id === accountId)?.name ?? "Someone";
const logged = (a: HostApp, who: string, what: string): HostApp => ({ ...a, activity: [{ at: new Date().toISOString(), who, what }, ...a.activity].slice(0, 100) });

export function createApp(
  ownerId: string,
  input: { name: string; origins: string; environment?: AppSettings["environment"]; contract?: Omit<AttachedContract, "attachedAt"> | null },
): Result<HostApp> {
  const id = slugify(input.name);
  const environment = input.environment ?? "development";
  const errors: Record<string, string> = {};
  if (!id) errors.name = "Enter a name with at least one letter or number.";
  else if (read().apps.some((a) => a.ownerId === ownerId && a.id === id)) errors.name = `You already have an app with the id "${id}".`;
  const o = originErrors(input.origins, environment);
  if (o.error) errors.origins = o.error;
  if (Object.keys(errors).length) return fail(errors);
  const now = new Date().toISOString();
  const settings = { ...defaultSettings(), environment };
  let app: HostApp = normalizeApp({
    id,
    name: input.name.trim(),
    ownerId,
    origins: o.origins,
    ...newKeys(),
    done: [],
    createdAt: now,
    settings,
    // The contract takes the app's id, so tokens and the registry agree on it.
    contract: input.contract ? { ...input.contract, model: { ...input.contract.model, app: id }, attachedAt: now } : null,
  });
  app = logged(app, actor(ownerId), input.contract ? `Created the app with the ${input.contract.model.app} contract from the playground` : "Created the app");
  write({ ...read(), apps: [...read().apps, app] });
  return { ok: true, value: app };
}

function updateApp(ownerId: string, id: string, change: (a: HostApp) => HostApp) {
  write({ ...read(), apps: read().apps.map((a) => (a.ownerId === ownerId && a.id === id ? change(a) : a)) });
}

export function updateGeneral(ownerId: string, id: string, input: { name: string; origins: string; environment: AppSettings["environment"] }): Result<null> {
  const errors: Record<string, string> = {};
  if (!input.name.trim()) errors.name = "Enter a name.";
  const o = originErrors(input.origins, input.environment);
  if (o.error) errors.origins = o.error;
  if (Object.keys(errors).length) return fail(errors);
  updateApp(ownerId, id, (a) => {
    const changes = [
      a.name !== input.name.trim() && `renamed it to ${input.name.trim()}`,
      a.origins.join() !== o.origins.join() && "changed the allowed origins",
      a.settings.environment !== input.environment && `moved it to ${input.environment}`,
    ].filter(Boolean);
    const next = {
      ...a,
      name: input.name.trim(),
      origins: o.origins,
      settings: { ...a.settings, environment: input.environment, requireSignature: input.environment === "production" ? true : a.settings.requireSignature },
    };
    return changes.length ? logged(next, actor(ownerId), cap(changes.join(", "))) : next;
  });
  return { ok: true, value: null };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Saves a settings change and notes it in the app's activity. Production always keeps signatures required. */
export function updateSettings(ownerId: string, id: string, settings: AppSettings, what: string) {
  updateApp(ownerId, id, (a) =>
    logged({ ...a, settings: { ...settings, requireSignature: settings.environment === "production" ? true : settings.requireSignature } }, actor(ownerId), what),
  );
}

export function attachContract(ownerId: string, id: string, contract: Omit<AttachedContract, "attachedAt">, what: string) {
  updateApp(ownerId, id, (a) => logged({ ...a, contract: { ...contract, attachedAt: new Date().toISOString() } }, actor(ownerId), what));
}

export function signContract(ownerId: string, id: string, review: ReviewRecord) {
  updateApp(ownerId, id, (a) => (a.contract ? logged({ ...a, contract: { ...a.contract, review } }, actor(ownerId), `Signed the review for ${review.version}`) : a));
}

export function detachContract(ownerId: string, id: string) {
  updateApp(ownerId, id, (a) => logged({ ...a, contract: null }, actor(ownerId), "Removed the contract"));
}

/** Simulated `push`: records the version and hash. The caller checks the signature rule first. */
export function recordPush(ownerId: string, id: string, push: Omit<Push, "at" | "by">) {
  const by = actor(ownerId);
  updateApp(ownerId, id, (a) => logged({ ...a, pushes: [{ ...push, at: new Date().toISOString(), by }, ...a.pushes].slice(0, 50) }, by, `Pushed contract ${push.version}`));
}

export const rotateKeys = (ownerId: string, id: string) => updateApp(ownerId, id, (a) => logged({ ...a, ...newKeys() }, actor(ownerId), "Rotated the keys"));

export const toggleStep = (ownerId: string, id: string, step: string) =>
  updateApp(ownerId, id, (a) => ({ ...a, done: a.done.includes(step) ? a.done.filter((s) => s !== step) : [...a.done, step] }));

export function deleteApp(ownerId: string, id: string) {
  write({ ...read(), apps: read().apps.filter((a) => !(a.ownerId === ownerId && a.id === id)) });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function currentAccount(): Account | null {
  const s = read();
  return s.accounts.find((a) => a.id === s.session) ?? null;
}

export const appsOf = (ownerId: string) => read().apps.filter((a) => a.ownerId === ownerId);

/** Only a path on this site: `//evil.example` and absolute URLs fall back to the dashboard. */
export const safeNext = (next: string | null) => (next && /^\/(?!\/)/.test(next) && !next.includes("\\") ? next : "/dashboard");

/** Re-renders when anything changes. */
export function useAccountState() {
  return useSyncExternalStore(subscribe, read);
}
export function useAccount(): Account | null {
  useAccountState();
  return currentAccount();
}
