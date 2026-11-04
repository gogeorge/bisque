import { useSyncExternalStore } from "react";

/**
 * The simulated back end: accounts, sessions and apps in this browser's
 * localStorage. Nothing here leaves the browser. Passwords are checked for
 * length and then dropped, never stored, so any password logs in to an
 * existing account. Replace this module to connect a real service; the pages
 * only use what it exports.
 */
export type Account = { id: string; name: string; email: string; company: string; createdAt: string };

export type HostApp = {
  id: string;
  name: string;
  ownerId: string;
  origins: string[];
  publishableKey: string;
  secretKey: string;
  /** Ids of the setup steps ticked off. */
  done: string[];
  createdAt: string;
};

type State = { accounts: Account[]; apps: HostApp[]; session: string | null };
export type Result<T> = { ok: true; value: T } | { ok: false; errors: Record<string, string> };

const KEY = "bisque.site.v1";
const EMPTY: State = { accounts: [], apps: [], session: null };

function load(): State {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? { ...EMPTY, ...(JSON.parse(raw) as Partial<State>) } : EMPTY;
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

const MIN_PASSWORD = 8;

export function signUp(input: { name: string; email: string; company: string; password: string }): Result<Account> {
  const email = normalizeEmail(input.email);
  const errors: Record<string, string> = {};
  if (!input.name.trim()) errors.name = "Enter your name.";
  if (!input.company.trim()) errors.company = "Enter your company or project.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = "Enter an email address like you@company.com.";
  else if (read().accounts.some((a) => a.email === email)) errors.email = "There is already an account with this email. Log in instead.";
  if (input.password.length < MIN_PASSWORD) errors.password = `Use at least ${MIN_PASSWORD} characters.`;
  if (Object.keys(errors).length) return fail(errors);
  const account: Account = { id: `acct_${randomHex(6)}`, name: input.name.trim(), email, company: input.company.trim(), createdAt: new Date().toISOString() };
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

const newKeys = () => ({ publishableKey: `pk_fake_${randomHex(12)}`, secretKey: `sk_fake_${randomHex(24)}` });

export function createApp(ownerId: string, input: { name: string; origins: string }): Result<HostApp> {
  const id = slugify(input.name);
  const { origins, bad } = parseOrigins(input.origins);
  const errors: Record<string, string> = {};
  if (!id) errors.name = "Enter a name with at least one letter or number.";
  else if (read().apps.some((a) => a.ownerId === ownerId && a.id === id)) errors.name = `You already have an app with the id "${id}".`;
  if (bad.length) errors.origins = `Not a valid origin: ${bad.join(", ")}. Use https://app.example.com, or http://localhost:3000 for development.`;
  else if (!origins.length) errors.origins = "Add at least one origin, such as http://localhost:3000.";
  if (Object.keys(errors).length) return fail(errors);
  const app: HostApp = { id, name: input.name.trim(), ownerId, origins, ...newKeys(), done: [], createdAt: new Date().toISOString() };
  write({ ...read(), apps: [...read().apps, app] });
  return { ok: true, value: app };
}

function updateApp(ownerId: string, id: string, change: (a: HostApp) => HostApp) {
  write({ ...read(), apps: read().apps.map((a) => (a.ownerId === ownerId && a.id === id ? change(a) : a)) });
}

export const rotateKeys = (ownerId: string, id: string) => updateApp(ownerId, id, (a) => ({ ...a, ...newKeys() }));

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
