import { beforeEach, describe, expect, it, vi } from "vitest";
import { appsOf, createApp, currentAccount, deleteApp, logIn, logOut, parseOrigins, resetForTest, rotateKeys, safeNext, signUp, slugify, toggleStep } from "../src/account";

const person = { name: "Sam Rivera", email: "Sam@Example.com ", company: "Fernhill", password: "long enough" };

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) });
  resetForTest();
});

const account = () => {
  const r = signUp(person);
  if (!r.ok) throw new Error("sign-up failed");
  return r.value;
};

describe("simulated accounts", () => {
  it("signs up, normalizes the email, and starts a session", () => {
    const a = account();
    expect(a.email).toBe("sam@example.com");
    expect(currentAccount()?.id).toBe(a.id);
  });

  it("never stores the password", () => {
    account();
    expect(JSON.stringify(localStorage.getItem("bisque.site.v1"))).not.toContain(person.password);
  });

  it("reports every invalid field at once", () => {
    const r = signUp({ name: " ", email: "nope", company: "", password: "short" });
    expect(r.ok === false && Object.keys(r.errors).sort()).toEqual(["company", "email", "name", "password"]);
  });

  it("refuses a second account with the same email", () => {
    account();
    const r = signUp({ ...person, email: "sam@example.com" });
    expect(r.ok === false && r.errors.email).toMatch(/already/);
  });

  it("logs out and back in, and survives a reload", () => {
    const a = account();
    logOut();
    expect(currentAccount()).toBeNull();
    expect(logIn({ email: "nobody@example.com", password: "x" }).ok).toBe(false);
    expect(logIn({ email: person.email, password: "" }).ok).toBe(false);
    expect(logIn({ email: person.email, password: "anything" }).ok).toBe(true);
    resetForTest();
    expect(currentAccount()?.id).toBe(a.id);
  });
});

describe("safeNext", () => {
  it("only follows a path on this site", () => {
    expect(safeNext("/dashboard/apps/x")).toBe("/dashboard/apps/x");
    for (const bad of [null, "", "//evil.example", "https://evil.example", "/\\evil.example", "javascript:alert(1)"]) expect(safeNext(bad)).toBe("/dashboard");
  });
});

describe("apps", () => {
  const origins = "https://app.example.com\nhttp://localhost:3000";

  it("creates an app with an id from its name, and placeholder keys", () => {
    const a = account();
    const r = createApp(a.id, { name: "Fernhill Órders!", origins });
    if (!r.ok) throw new Error("create failed");
    expect(r.value.id).toBe("fernhill-orders");
    expect(r.value.secretKey).toMatch(/^sk_fake_[0-9a-f]{48}$/);
    expect(r.value.publishableKey).toMatch(/^pk_fake_/);
    expect(r.value.origins).toEqual(["https://app.example.com", "http://localhost:3000"]);
  });

  it("refuses duplicate ids, empty names and bad origins", () => {
    const a = account();
    createApp(a.id, { name: "One", origins });
    const dup = createApp(a.id, { name: "one", origins });
    expect(dup.ok === false && dup.errors.name).toMatch(/already/);
    const empty = createApp(a.id, { name: "!!!", origins: "" });
    expect(empty.ok === false && Object.keys(empty.errors).sort()).toEqual(["name", "origins"]);
  });

  it("keeps each account's apps apart", () => {
    const a = account();
    createApp(a.id, { name: "One", origins });
    const other = signUp({ ...person, email: "other@example.com" });
    if (!other.ok) throw new Error("sign-up failed");
    expect(appsOf(other.value.id)).toEqual([]);
    deleteApp(other.value.id, "one");
    expect(appsOf(a.id)).toHaveLength(1);
  });

  it("toggles steps, rotates keys and deletes", () => {
    const a = account();
    createApp(a.id, { name: "One", origins });
    toggleStep(a.id, "one", "install");
    expect(appsOf(a.id)[0].done).toEqual(["install"]);
    toggleStep(a.id, "one", "install");
    expect(appsOf(a.id)[0].done).toEqual([]);
    const before = appsOf(a.id)[0].secretKey;
    rotateKeys(a.id, "one");
    expect(appsOf(a.id)[0].secretKey).not.toBe(before);
    deleteApp(a.id, "one");
    expect(appsOf(a.id)).toEqual([]);
  });
});

describe("parseOrigins", () => {
  it("accepts https anywhere and http on localhost only", () => {
    expect(parseOrigins("https://a.example, http://localhost:3000 https://a.example").origins).toEqual(["https://a.example", "http://localhost:3000"]);
    expect(parseOrigins("http://a.example").bad).toEqual(["http://a.example"]);
  });

  it("refuses anything that isn't a bare origin", () => {
    expect(parseOrigins("https://a.example/path a.example ftp://a.example").bad).toHaveLength(3);
  });
});

describe("slugify", () => {
  it("makes a safe id", () => {
    expect(slugify("  Ana's Cafe & Bar ")).toBe("ana-s-cafe-bar");
  });
});
