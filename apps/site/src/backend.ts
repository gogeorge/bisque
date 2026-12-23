import { useSyncExternalStore } from "react";
import * as local from "./account";
import type { HostedState, PlanOffer, Result } from "./account";

/**
 * What the pages call to change anything. In the public preview these are the
 * simulated functions in account.ts. A site built with VITE_BISQUE_HOSTED=1
 * sends them to the hosted service instead, which answers with the new state,
 * so the pages read the same way in both.
 */
export const HOSTED = import.meta.env?.VITE_BISQUE_HOSTED === "1";

const OFFLINE = "We couldn't reach the server. Check your connection and try again.";

let problem: string | null = null;
const listeners = new Set<() => void>();
export function setProblem(p: string | null) {
  problem = p;
  for (const l of listeners) l();
}
/** A failure that belongs to no field of a form, shown at the top of the page. */
export const useProblem = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => problem,
  );

type Answer<T> = ({ ok: true; value: T } | { ok: false; errors: Record<string, string> }) & { state?: HostedState | null };

export async function call<T>(path: string, body?: unknown): Promise<Result<T>> {
  let r: Answer<T>;
  try {
    const res = await fetch(`/api${path}`, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    r = (await res.json()) as Answer<T>;
    if (res.status === 401) r.state = null;
  } catch {
    r = { ok: false, errors: { form: OFFLINE } };
  }
  setProblem(r.ok ? null : (r.errors.form ?? null));
  if (r.state !== undefined) local.hydrate(r.state);
  return r.ok ? { ok: true, value: r.value } : { ok: false, errors: r.errors };
}

/** Reads the session before the first page is drawn. */
export const boot = async () => void (HOSTED && (await call("/state")));

type Fn = (...a: never[]) => unknown;
/** The simulated function, or a request to the service that takes the same arguments. */
const pick = <F extends Fn>(sim: F, remote: (...a: Parameters<F>) => Promise<Result<unknown>>) =>
  (HOSTED ? remote : async (...a: Parameters<F>) => sim(...a)) as unknown as (...a: Parameters<F>) => Promise<ReturnType<F> extends Result<infer T> ? Result<T> : Result<null>>;

const app = (id: string, action: string, body: unknown = {}) => call(`/apps/${encodeURIComponent(id)}/${action}`, body);

export const signUp = pick(local.signUp, (i) => call("/signup", i));
export const logIn = pick(local.logIn, (i) => call("/login", i));
export const logOut = pick(local.logOut, () => call("/logout", {}));

/** The value is a message for the user when a new email address has to be confirmed first. */
export const updateProfile = async (accountId: string, input: { name: string; email: string; company: string }): Promise<Result<string | null>> => {
  if (HOSTED) return call("/account/profile", input);
  const r = local.updateProfile(accountId, input);
  return r.ok ? { ok: true, value: null } : r;
};
export const changePassword = pick(local.changePassword, (_, i) => call("/account/password", i));
export const setNotifications = pick(local.setNotifications, (_, n) => call("/account/notifications", n));
export const deleteAccount = pick(local.deleteAccount, (_, confirm) => call("/account/delete", { confirm }));

export const inviteMember = pick(local.inviteMember, (_, i) => call("/team/invite", i));
export const setMemberRole = pick(local.setMemberRole, (_, id, role) => call(`/team/members/${id}/role`, { role }));
export const removeMember = pick(local.removeMember, (_, id) => call(`/team/members/${id}/remove`, {}));

export const createApp = async (accountId: string, input: Parameters<typeof local.createApp>[1]): Promise<Result<{ id: string; contract: boolean }>> => {
  if (HOSTED) return call("/apps/new", { ...input, environment: input.environment ?? "development" });
  const r = local.createApp(accountId, input);
  return r.ok ? { ok: true, value: { id: r.value.id, contract: !!r.value.contract } } : r;
};
export const updateGeneral = pick(local.updateGeneral, (_, id, i) => app(id, "general", i));
export const updateSettings = pick(local.updateSettings, (_, id, settings, what) => app(id, "settings", { settings, what }));
export const attachContract = pick(local.attachContract, (_, id, c, what) => app(id, "contract", { model: c.model, what }));
export const detachContract = pick(local.detachContract, (_, id) => app(id, "contract", { model: null }));
export const signContract = pick(local.signContract, (_, id, review) => app(id, "sign", { review }));
export const recordPush = async (accountId: string, id: string, push: { version: string; hash: string }, manifest: unknown) =>
  HOSTED ? app(id, "push", { manifest }) : local.recordPush(accountId, id, push);
export const rotateKeys = pick(local.rotateKeys, (_, id) => app(id, "rotate"));
export const toggleStep = pick(local.toggleStep, (_, id, step) => app(id, "step", { step }));
export const deleteApp = pick(local.deleteApp, (_, id) => app(id, "delete"));

/** The hosted state never carries secret keys, so one is fetched when someone asks to see it. */
export async function secretOf(a: local.HostApp): Promise<string | null> {
  if (!HOSTED) return a.secretKey;
  const r = await call<string>(`/apps/${encodeURIComponent(a.id)}/secret`, {});
  return r.ok ? r.value : null;
}

// ── Only with the hosted service ───────────────────────────────────────────

export const verifyEmail = (token: string) => call<string>("/verify", { token });
export const resendVerification = () => call<null>("/account/resend", {});
export const forgotPassword = (email: string) => call<null>("/forgot", { email });
export const resetPassword = (token: string, password: string) => call<null>("/reset", { token, password });
export const readInvite = (token: string) => call<{ email: string; role: string; team: string }>("/invite", { token });
export const joinTeam = (token: string) => call<null>("/team/join", { token });
export const switchTeam = (team: string) => call<null>("/team/switch", { team });
export const readPlans = () => call<PlanOffer[]>("/billing/plans");
/** A page at Stripe to send the browser to. */
export const checkout = (plan: string) => call<string>("/billing/checkout", { plan });
export const portal = () => call<string>("/billing/portal", {});

/** The hosted team in view, or undefined in the preview. */
export const useHosted = () => local.useAccountState().hosted;
/** Whether the signed-in person may do something. In the preview, everyone owns their account. */
export function useCan() {
  const hosted = useHosted();
  return (ability: (typeof local.TEAM_ABILITIES)[number]["id"]) =>
    !hosted || (local.TEAM_ABILITIES.find((a) => a.id === ability)!.roles as readonly string[]).includes(hosted.role);
}
