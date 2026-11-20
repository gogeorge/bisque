import { useSyncExternalStore } from "react";

/**
 * Accounts, sessions and host apps for the dashboard. The pages talk to an
 * `AccountService` and nothing else, so connecting a real back end means
 * implementing that interface, or serving the REST API `httpAccountService`
 * calls and setting `VITE_ACCOUNT_API` to its base URL at build time.
 *
 * Without it, `localAccountService` simulates everything in this browser's
 * localStorage: nothing leaves the browser, passwords are checked for length
 * and then dropped, never stored, so any password logs in to an existing account.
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

export type Result<T> = { ok: true; value: T } | { ok: false; errors: Record<string, string> };

/** What the signed-in browser sees: its account, if any, and that account's apps. */
export type AccountSnapshot = { account: Account | null; apps: HostApp[] };

export interface AccountService {
  /** The latest known state; must return the same object until something changes, for useSyncExternalStore. */
  snapshot(): AccountSnapshot;
  subscribe(listener: () => void): () => void;
  signUp(input: { name: string; email: string; company: string; password: string }): Promise<Result<Account>>;
  logIn(input: { email: string; password: string }): Promise<Result<Account>>;
  logOut(): Promise<void>;
  /** The rest act for the signed-in account; the service, not the page, decides whose apps they touch. */
  createApp(input: { name: string; origins: string }): Promise<Result<HostApp>>;
  rotateKeys(appId: string): Promise<void>;
  toggleStep(appId: string, step: string): Promise<void>;
  deleteApp(appId: string): Promise<void>;
}

const randomHex = (bytes: number) => [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
const fail = (errors: Record<string, string>) => ({ ok: false as const, errors });
const normalizeEmail = (email: string) => email.trim().toLowerCase();

const MIN_PASSWORD = 8;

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

/** Field errors a real service should also return, so the forms can check before a round trip. */
export function signUpErrors(input: { name: string; email: string; company: string; password: string }): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!input.name.trim()) errors.name = "Enter your name.";
  if (!input.company.trim()) errors.company = "Enter your company or project.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeEmail(input.email))) errors.email = "Enter an email address like you@company.com.";
  if (input.password.length < MIN_PASSWORD) errors.password = `Use at least ${MIN_PASSWORD} characters.`;
  return errors;
}

export function appErrors(input: { name: string; origins: string }): Record<string, string> {
  const { origins, bad } = parseOrigins(input.origins);
  const errors: Record<string, string> = {};
  if (!slugify(input.name)) errors.name = "Enter a name with at least one letter or number.";
  if (bad.length) errors.origins = `Not a valid origin: ${bad.join(", ")}. Use https://app.example.com, or http://localhost:3000 for development.`;
  else if (!origins.length) errors.origins = "Add at least one origin, such as http://localhost:3000.";
  return errors;
}

/** Only a path on this site: `//evil.example` and absolute URLs fall back to the dashboard. */
export const safeNext = (next: string | null) => (next && /^\/(?!\/)/.test(next) && !next.includes("\\") ? next : "/dashboard");

type LocalState = { accounts: Account[]; apps: HostApp[]; session: string | null };
const KEY = "bisque.site.v1";
const EMPTY: LocalState = { accounts: [], apps: [], session: null };

/** The simulation: every account and app in this browser's localStorage. */
export function localAccountService(storage: () => Storage | undefined = () => globalThis.localStorage): AccountService {
  let state: LocalState | null = null;
  let snap: AccountSnapshot | null = null;
  const listeners = new Set<() => void>();
  const read = (): LocalState => {
    if (state) return state;
    try {
      const raw = storage()?.getItem(KEY);
      state = raw ? { ...EMPTY, ...(JSON.parse(raw) as Partial<LocalState>) } : EMPTY;
    } catch {
      state = EMPTY;
    }
    return state;
  };
  const write = (next: LocalState) => {
    state = next;
    snap = null;
    try {
      storage()?.setItem(KEY, JSON.stringify(next));
    } catch {
      // Private mode or a full disk: the session still works until the tab closes.
    }
    for (const l of listeners) l();
  };
  const me = () => read().accounts.find((a) => a.id === read().session) ?? null;
  const newKeys = () => ({ publishableKey: `pk_fake_${randomHex(12)}`, secretKey: `sk_fake_${randomHex(24)}` });
  const updateApp = (id: string, change: (a: HostApp) => HostApp) => {
    const owner = me()?.id;
    if (owner) write({ ...read(), apps: read().apps.map((a) => (a.ownerId === owner && a.id === id ? change(a) : a)) });
  };
  return {
    snapshot() {
      if (!snap) {
        const account = me();
        snap = { account, apps: account ? read().apps.filter((a) => a.ownerId === account.id) : [] };
      }
      return snap;
    },
    subscribe(l) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    async signUp(input) {
      const email = normalizeEmail(input.email);
      const errors = signUpErrors(input);
      if (!errors.email && read().accounts.some((a) => a.email === email)) errors.email = "There is already an account with this email. Log in instead.";
      if (Object.keys(errors).length) return fail(errors);
      const account: Account = { id: `acct_${randomHex(6)}`, name: input.name.trim(), email, company: input.company.trim(), createdAt: new Date().toISOString() };
      write({ ...read(), accounts: [...read().accounts, account], session: account.id });
      return { ok: true, value: account };
    },
    async logIn(input) {
      const account = read().accounts.find((a) => a.email === normalizeEmail(input.email));
      if (!input.password) return fail({ password: "Enter your password." });
      if (!account) return fail({ email: "No account in this browser uses that email." });
      write({ ...read(), session: account.id });
      return { ok: true, value: account };
    },
    async logOut() {
      write({ ...read(), session: null });
    },
    async createApp(input) {
      const owner = me();
      if (!owner) return fail({ name: "Log in first." });
      const errors = appErrors(input);
      const id = slugify(input.name);
      if (!errors.name && read().apps.some((a) => a.ownerId === owner.id && a.id === id)) errors.name = `You already have an app with the id "${id}".`;
      if (Object.keys(errors).length) return fail(errors);
      const app: HostApp = {
        id,
        name: input.name.trim(),
        ownerId: owner.id,
        origins: parseOrigins(input.origins).origins,
        ...newKeys(),
        done: [],
        createdAt: new Date().toISOString(),
      };
      write({ ...read(), apps: [...read().apps, app] });
      return { ok: true, value: app };
    },
    async rotateKeys(id) {
      updateApp(id, (a) => ({ ...a, ...newKeys() }));
    },
    async toggleStep(id, step) {
      updateApp(id, (a) => ({ ...a, done: a.done.includes(step) ? a.done.filter((s) => s !== step) : [...a.done, step] }));
    },
    async deleteApp(id) {
      const owner = me()?.id;
      if (owner) write({ ...read(), apps: read().apps.filter((a) => !(a.ownerId === owner && a.id === id)) });
    },
  };
}

/**
 * A client for a real account service, on the same origin or one that allows
 * this site with credentials. The session is the service's cookie; this side
 * holds no token. The API it expects:
 *
 *   GET    /session            → { account, apps }
 *   POST   /signup             { name, email, company, password } → Result<Account>
 *   POST   /login              { email, password } → Result<Account>
 *   POST   /logout
 *   POST   /apps               { name, origins } → Result<HostApp>
 *   POST   /apps/:id/rotate
 *   POST   /apps/:id/steps     { step }  (toggles it)
 *   DELETE /apps/:id
 *
 * A Result is `{ ok: true, value }`, or `{ ok: false, errors }` with a 4xx
 * status and one message per form field. After every change the client
 * reads /session again, so the service stays the authority.
 */
export function httpAccountService(base: string, f: typeof fetch = (...a) => fetch(...a)): AccountService {
  const url = base.replace(/\/$/, "");
  let snap: AccountSnapshot = { account: null, apps: [] };
  const listeners = new Set<() => void>();
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await f(`${url}${path}`, {
      method,
      credentials: "include",
      headers: body === undefined ? {} : { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = res.headers.get("content-type")?.includes("json") ? await res.json() : undefined;
    return { res, json };
  };
  const refresh = async () => {
    const { res, json } = await call("GET", "/session");
    snap = res.ok && json ? { account: json.account ?? null, apps: json.apps ?? [] } : { account: null, apps: [] };
    for (const l of listeners) l();
  };
  const result = async <T>(method: string, path: string, body: unknown): Promise<Result<T>> => {
    try {
      const { res, json } = await call(method, path, body);
      await refresh();
      if (res.ok && json?.ok) return json as Result<T>;
      return fail(json?.errors ?? { form: `The account service answered ${res.status}.` });
    } catch {
      return fail({ form: "Couldn't reach the account service. Check your connection and try again." });
    }
  };
  const act = async (method: string, path: string, body?: unknown) => {
    await call(method, path, body);
    await refresh();
  };
  void refresh().catch(() => {});
  return {
    snapshot: () => snap,
    subscribe(l) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    signUp: (input) => result("POST", "/signup", input),
    logIn: (input) => result("POST", "/login", input),
    logOut: () => act("POST", "/logout"),
    createApp: (input) => result("POST", "/apps", input),
    rotateKeys: (id) => act("POST", `/apps/${encodeURIComponent(id)}/rotate`),
    toggleStep: (id, step) => act("POST", `/apps/${encodeURIComponent(id)}/steps`, { step }),
    deleteApp: (id) => act("DELETE", `/apps/${encodeURIComponent(id)}`),
  };
}

const api = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_ACCOUNT_API;
let service: AccountService = api ? httpAccountService(api) : localAccountService();

/** The service the pages use. For tests, and for a host app that brings its own. */
export function setAccountService(s: AccountService) {
  service = s;
}
export const accounts = () => service;

/** Whether accounts are simulated in this browser, so pages can say so. */
export const isSimulated = !api;

/** Re-renders when anything changes. */
export function useAccountSnapshot(): AccountSnapshot {
  return useSyncExternalStore(
    (l) => service.subscribe(l),
    () => service.snapshot(),
  );
}
export const useAccount = () => useAccountSnapshot().account;
