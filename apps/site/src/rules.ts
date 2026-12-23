import { DEFAULT_MODEL } from "@bisquejs/core";
import type { ReviewRecord } from "@bisquejs/cli/review";
import type { AutomationsModel, ContractModel, RoleModel } from "./builder/model";

/**
 * What an account, a team and an app are, and the rules for their values.
 * Shared by the simulated back end in this site and the hosted service, so
 * both accept and refuse the same things.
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
  { id: "billing", label: "Change the plan and payment details", roles: ["owner", "admin"], hosted: true },
  { id: "account", label: "Delete the account", roles: ["owner"] },
] as const satisfies readonly { id: string; label: string; roles: readonly TeamRole[]; hosted?: true }[];

export type Member = {
  id: string;
  /** The account whose team this is. */
  teamOf: string;
  email: string;
  name: string;
  role: Exclude<TeamRole, "owner">;
  /** The simulated back end only ever invites: nobody can accept in another browser. */
  status: "invited" | "active";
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

export type Result<T> = { ok: true; value: T } | { ok: false; errors: Record<string, string> };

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

export const normalizeEmail = (email: string) => email.trim().toLowerCase();
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const MIN_PASSWORD = 8;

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

export const originErrors = (text: string, environment: AppSettings["environment"]) => {
  const { origins, bad } = parseOrigins(text);
  if (bad.length) return { origins, error: `Not a valid origin: ${bad.join(", ")}. Use https://app.example.com, or http://localhost:3000 for development.` };
  if (!origins.length) return { origins, error: "Add at least one origin, such as http://localhost:3000." };
  const local = origins.filter((o) => o.startsWith("http://"));
  if (environment === "production" && local.length) return { origins, error: `A production app only accepts https origins. Remove ${local.join(", ")}.` };
  return { origins, error: null };
};

export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ── Only from the hosted service ───────────────────────────────────────────

export type PlanLimits = { apps: number | null; seats: number | null; requestsPerMonth: number | null; modelUsdPerMonth: number | null };
export type MonthUsage = { requests: number; tokens: number; costUsd: number; unpriced: number };
export type PlanOffer = { id: string; name: string; describe: string; limits: PlanLimits; models: string[]; metered: boolean; paid: boolean; price: string | null };

/** What the signed-in person may see of the team they are looking at. */
export type HostedState = {
  account: Account;
  members: Member[];
  apps: HostApp[];
  hosted: {
    role: TeamRole;
    team: string;
    teams: { id: string; name: string; role: TeamRole }[];
    /** Whether this person has confirmed their email address. */
    verified: boolean;
    owner: { name: string; email: string; you: boolean };
    conductorUrl: string;
    /** This month, by app id. */
    usage: Record<string, MonthUsage>;
    billing: {
      /** Whether the server has Stripe set up. */
      on: boolean;
      plan: { id: string; name: string; limits: PlanLimits; models: string[]; metered: boolean } | null;
      /** The Stripe subscription's own status, such as past_due. */
      status: string | null;
      customer: boolean;
      renewsAt: string | null;
      cancelsAt: string | null;
      usage: MonthUsage;
      seats: number;
    };
  };
};
