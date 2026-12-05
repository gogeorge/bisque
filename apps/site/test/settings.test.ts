import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_LIMITS as CONDUCTOR_LIMITS } from "@crasi/bisque-conductor";
import { canAct, canAutomate, canRead, canWorkspace, toManifest } from "@crasi/bisque-contract";
import {
  appsOf,
  changePassword,
  createApp,
  currentAccount,
  DEFAULT_LIMITS,
  defaultSettings,
  deleteAccount,
  exportAccount,
  inviteMember,
  passwordStrength,
  recordPush,
  removeMember,
  resetForTest,
  setMemberRole,
  signUp,
  teamOf,
  updateGeneral,
  updateProfile,
  updateSettings,
} from "../src/account";
import { buildContract, sampleModel } from "../src/builder/model";
import { appContract, appContractCode, appExtras, conductorCode, envFile, tokenRouteCode } from "../src/dashboard/config";

let data: Map<string, string>;
beforeEach(() => {
  data = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) });
  resetForTest();
});

const owner = () => {
  const r = signUp({ name: "Sam Rivera", email: "sam@example.com", company: "Fernhill", password: "long enough" });
  if (!r.ok) throw new Error("sign-up failed");
  return r.value;
};
const app = (ownerId: string, environment: "development" | "production" = "development") => {
  const r = createApp(ownerId, {
    name: "Fernhill Orders",
    origins: environment === "production" ? "https://app.fernhill.example" : "http://localhost:3000",
    environment,
    contract: { model: sampleModel(), review: null },
  });
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.value;
};
const fresh = (ownerId: string) => appsOf(ownerId)[0];

describe("account settings", () => {
  it("updates the profile, refusing an email another account uses", () => {
    const a = owner();
    expect(updateProfile(a.id, { name: "Sam R.", email: "SAM.R@example.com", company: "Fernhill Ltd" })).toMatchObject({ ok: true, value: { email: "sam.r@example.com" } });
    signUp({ name: "Other", email: "other@example.com", company: "X", password: "long enough" });
    expect(updateProfile(a.id, { name: "Sam", email: "other@example.com", company: "F" })).toMatchObject({
      ok: false,
      errors: { email: expect.stringMatching(/Another account/) },
    });
  });

  it("checks a password change and never stores a password", () => {
    const a = owner();
    expect(changePassword(a.id, { current: "", next: "short", confirm: "nope" })).toMatchObject({
      ok: false,
      errors: { current: expect.any(String), next: expect.any(String), confirm: expect.any(String) },
    });
    expect(changePassword(a.id, { current: "long enough", next: "a new long one", confirm: "a new long one" }).ok).toBe(true);
    expect([...data.values()].join()).not.toContain("a new long one");
  });

  it("rates passwords roughly", () => {
    expect(passwordStrength("short").score).toBe(0);
    expect(passwordStrength("abcdefgh").score).toBe(1);
    expect(passwordStrength("abcdefghij").score).toBe(2);
    expect(passwordStrength("Abcdefgh-123").score).toBe(3);
  });

  it("exports, then deletes the account with everything it owns", () => {
    const a = owner();
    app(a.id);
    inviteMember(a.id, { email: "dana@example.com", name: "Dana", role: "developer" });
    const out = exportAccount(a.id);
    expect(out.apps).toHaveLength(1);
    expect(out.team).toHaveLength(1);
    expect(deleteAccount(a.id, "wrong@example.com").ok).toBe(false);
    expect(deleteAccount(a.id, "SAM@example.com").ok).toBe(true);
    expect(currentAccount()).toBeNull();
    expect(appsOf(a.id)).toEqual([]);
    expect(teamOf(a.id)).toEqual([]);
  });
});

describe("team", () => {
  it("invites, changes roles and removes, refusing duplicates and the owner", () => {
    const a = owner();
    const r = inviteMember(a.id, { email: "Dana@Example.com", name: "Dana", role: "viewer" });
    expect(r).toMatchObject({ ok: true, value: { email: "dana@example.com", role: "viewer", status: "invited" } });
    expect(inviteMember(a.id, { email: "dana@example.com", name: "", role: "admin" }).ok).toBe(false);
    expect(inviteMember(a.id, { email: "sam@example.com", name: "", role: "admin" }).ok).toBe(false);
    if (!r.ok) return;
    setMemberRole(a.id, r.value.id, "admin");
    expect(teamOf(a.id)[0].role).toBe("admin");
    removeMember(a.id, r.value.id);
    expect(teamOf(a.id)).toEqual([]);
  });
});

describe("apps", () => {
  it("gives a new app default settings, its contract under its own id, and an activity entry", () => {
    const a = owner();
    const x = app(a.id);
    expect(x.settings).toEqual(defaultSettings());
    expect(x.contract?.model.app).toBe("fernhill-orders");
    expect(x.activity[0]).toMatchObject({ who: "Sam Rivera" });
  });

  it("keeps production apps on https and signed reviews", () => {
    const a = owner();
    expect(createApp(a.id, { name: "Prod", origins: "http://localhost:3000", environment: "production" })).toMatchObject({
      ok: false,
      errors: { origins: expect.stringMatching(/https/) },
    });
    app(a.id, "production");
    updateSettings(a.id, "fernhill-orders", { ...fresh(a.id).settings, requireSignature: false }, "Tried");
    expect(fresh(a.id).settings.requireSignature).toBe(true);
    expect(updateGeneral(a.id, "fernhill-orders", { name: "Orders", origins: "https://a.example\nhttps://b.example", environment: "production" }).ok).toBe(true);
    expect(fresh(a.id)).toMatchObject({ name: "Orders", origins: ["https://a.example", "https://b.example"] });
  });

  it("opens apps saved before settings existed", () => {
    data.set(
      "bisque.site.v1",
      JSON.stringify({
        accounts: [{ id: "acct_1", name: "Old", email: "old@example.com", company: "Old", createdAt: "2026-01-01T00:00:00Z" }],
        apps: [
          { id: "old", name: "Old", ownerId: "acct_1", origins: ["http://localhost:3000"], publishableKey: "pk", secretKey: "sk", done: [], createdAt: "2026-01-01T00:00:00Z" },
        ],
        session: "acct_1",
      }),
    );
    resetForTest();
    expect(fresh("acct_1")).toMatchObject({ settings: defaultSettings(), contract: null, pushes: [], activity: [] });
    expect(currentAccount()?.notifications.automationAlerts).toBe(true);
  });

  it("records pushes, newest first", () => {
    const a = owner();
    app(a.id);
    recordPush(a.id, "fernhill-orders", { version: "1.0.0", hash: "abc" });
    recordPush(a.id, "fernhill-orders", { version: "1.0.1", hash: "def" });
    expect(fresh(a.id).pushes.map((p) => p.version)).toEqual(["1.0.1", "1.0.0"]);
    expect(fresh(a.id).activity[0].what).toBe("Pushed contract 1.0.1");
  });

  it("uses the conductor's own default limits", () => {
    expect(DEFAULT_LIMITS).toMatchObject({
      userPerMinute: CONDUCTOR_LIMITS.userPerMinute,
      tenantPerMinute: CONDUCTOR_LIMITS.tenantPerMinute,
      tokensPerDay: CONDUCTOR_LIMITS.tenantTokensPerDay,
    });
  });
});

describe("what settings write", () => {
  it("turns roles and automations into a contract the real defineBisque accepts", () => {
    const s = defaultSettings();
    s.roles[2] = { name: "member", reads: ["accounts", "orders"], intents: ["note.add"], workspace: false };
    s.roles.push({ name: "guest", reads: ["products"], intents: [], workspace: false });
    s.features.automations = true;
    s.automations = { ...s.automations, roles: ["owner", "admin", "member"], intents: ["note.add", "price.set"], channels: ["email", "inbox"], timeZone: "Europe/Bucharest" };
    const built = buildContract(sampleModel(), appExtras(s));
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const m = toManifest(built.contract);
    expect(canRead(m, "member", "orders")).toBe(true);
    expect(canRead(m, "member", "products")).toBe(false);
    expect(canAct(m, "member", "price.set")).toBe(false);
    expect(canAct(m, "guest", "note.add")).toBe(false);
    expect(canRead(m, "stranger", "orders")).toBe(false);
    expect(canWorkspace(m, "member")).toBe(false);
    expect(canAutomate(m, "guest")).toBe(false);
    expect(canAutomate(m, "member")).toBe(true);
    expect(m.automations).toMatchObject({ cadence: "day", timeZone: "Europe/Bucharest", channels: { email: {}, inbox: {} } });
    // price.set writes money: it can never run unattended, whatever the settings say.
    expect(m.intents["note.add"].automate).toBe(true);
    expect(m.intents["price.set"].automate).toBeFalsy();
  });

  it("drops intents when actions are off, and theme tokens when themes are off", () => {
    const s = defaultSettings();
    s.features.actions = false;
    s.features.themes = false;
    const built = buildContract(sampleModel(), appExtras(s));
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const m = toManifest(built.contract);
    expect(m.intents).toEqual({});
    expect(m.theme).toEqual({});
  });

  it("writes the config file, routes and environment from the app", () => {
    const a = owner();
    const x = app(a.id);
    const s = { ...x.settings, tokenMinutes: 5, providers: ["anthropic", "openai"] as const, limits: { ...x.settings.limits, userPerMinute: 10 } };
    const y = { ...x, settings: { ...s, providers: [...s.providers] } };
    expect(appContract(y)?.ok).toBe(true);
    expect(appContractCode(y)).toContain('member: { reads: "*", intents: "*", workspace: false },');
    expect(tokenRouteCode(y)).toContain("ttl: 300, // 5 minutes");
    expect(conductorCode(y)).toContain("fallbackProvider([");
    expect(conductorCode(y)).toContain("{ requireSignature: true }");
    const env = envFile(y);
    expect(env).toContain("BISQUE_LIMIT_USER_PER_MINUTE=10\n");
    expect(env).toContain("# BISQUE_LIMIT_TENANT_PER_MINUTE=120 (the default)");
    expect(env).toContain("OPENAI_API_KEY=your-openai-key");
  });
});
