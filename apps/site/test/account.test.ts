import { beforeEach, describe, expect, it } from "vitest";
import { type AccountService, httpAccountService, localAccountService, parseOrigins, safeNext, slugify } from "../src/account";

const person = { name: "Sam Rivera", email: "Sam@Example.com ", company: "Fernhill", password: "long enough" };
const origins = "https://app.example.com\nhttp://localhost:3000";

/** A localStorage stand-in that a second service instance can share, like a reload. */
let data: Map<string, string>;
const storage = () => ({ getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) }) as Storage;
let s: AccountService;
beforeEach(() => {
  data = new Map();
  s = localAccountService(storage);
});

const account = async () => {
  const r = await s.signUp(person);
  if (!r.ok) throw new Error("sign-up failed");
  return r.value;
};

describe("simulated accounts", () => {
  it("signs up, normalizes the email, and starts a session", async () => {
    const a = await account();
    expect(a.email).toBe("sam@example.com");
    expect(s.snapshot().account?.id).toBe(a.id);
  });

  it("never stores the password", async () => {
    await account();
    expect(data.get("bisque.site.v1")).not.toContain(person.password);
  });

  it("reports every invalid field at once", async () => {
    const r = await s.signUp({ name: " ", email: "nope", company: "", password: "short" });
    expect(r.ok === false && Object.keys(r.errors).sort()).toEqual(["company", "email", "name", "password"]);
  });

  it("refuses a second account with the same email", async () => {
    await account();
    const r = await s.signUp({ ...person, email: "sam@example.com" });
    expect(r.ok === false && r.errors.email).toMatch(/already/);
  });

  it("logs out and back in, and survives a reload", async () => {
    const a = await account();
    await s.logOut();
    expect(s.snapshot().account).toBeNull();
    expect((await s.logIn({ email: "nobody@example.com", password: "x" })).ok).toBe(false);
    expect((await s.logIn({ email: person.email, password: "" })).ok).toBe(false);
    expect((await s.logIn({ email: person.email, password: "anything" })).ok).toBe(true);
    expect(localAccountService(storage).snapshot().account?.id).toBe(a.id);
  });

  it("keeps the same snapshot until something changes, and tells subscribers", async () => {
    await account();
    const before = s.snapshot();
    expect(s.snapshot()).toBe(before);
    let calls = 0;
    const leave = s.subscribe(() => calls++);
    await s.createApp({ name: "One", origins });
    expect(s.snapshot()).not.toBe(before);
    leave();
    await s.logOut();
    expect(calls).toBe(1);
  });
});

describe("safeNext", () => {
  it("only follows a path on this site", () => {
    expect(safeNext("/dashboard/apps/x")).toBe("/dashboard/apps/x");
    for (const bad of [null, "", "//evil.example", "https://evil.example", "/\\evil.example", "javascript:alert(1)"]) expect(safeNext(bad)).toBe("/dashboard");
  });
});

describe("apps", () => {
  it("creates an app with an id from its name, and placeholder keys", async () => {
    await account();
    const r = await s.createApp({ name: "Fernhill Órders!", origins });
    if (!r.ok) throw new Error("create failed");
    expect(r.value.id).toBe("fernhill-orders");
    expect(r.value.secretKey).toMatch(/^sk_fake_[0-9a-f]{48}$/);
    expect(r.value.publishableKey).toMatch(/^pk_fake_/);
    expect(r.value.origins).toEqual(["https://app.example.com", "http://localhost:3000"]);
  });

  it("refuses duplicate ids, empty names, bad origins, and anyone logged out", async () => {
    await account();
    await s.createApp({ name: "One", origins });
    const dup = await s.createApp({ name: "one", origins });
    expect(dup.ok === false && dup.errors.name).toMatch(/already/);
    const empty = await s.createApp({ name: "!!!", origins: "" });
    expect(empty.ok === false && Object.keys(empty.errors).sort()).toEqual(["name", "origins"]);
    await s.logOut();
    expect((await s.createApp({ name: "Two", origins })).ok).toBe(false);
  });

  it("keeps each account's apps apart", async () => {
    await account();
    await s.createApp({ name: "One", origins });
    await s.logOut();
    const other = await s.signUp({ ...person, email: "other@example.com" });
    if (!other.ok) throw new Error("sign-up failed");
    expect(s.snapshot().apps).toEqual([]);
    await s.deleteApp("one");
    await s.rotateKeys("one");
    await s.logIn({ email: person.email, password: "x" });
    expect(s.snapshot().apps).toHaveLength(1);
  });

  it("toggles steps, rotates keys and deletes", async () => {
    await account();
    await s.createApp({ name: "One", origins });
    await s.toggleStep("one", "install");
    expect(s.snapshot().apps[0].done).toEqual(["install"]);
    await s.toggleStep("one", "install");
    expect(s.snapshot().apps[0].done).toEqual([]);
    const before = s.snapshot().apps[0].secretKey;
    await s.rotateKeys("one");
    expect(s.snapshot().apps[0].secretKey).not.toBe(before);
    await s.deleteApp("one");
    expect(s.snapshot().apps).toEqual([]);
  });
});

describe("httpAccountService", () => {
  /** A service that keeps one account and answers the documented API. */
  function server() {
    const calls: string[] = [];
    let session: { account: unknown; apps: unknown[] } = { account: null, apps: [] };
    const fetch = (async (url: string, init: RequestInit = {}) => {
      const path = url.replace("https://accounts.example/v1", "");
      calls.push(`${init.method} ${path} ${init.credentials}`);
      const json = (body: unknown, status = 200) => Response.json(body, { status });
      if (init.method === "GET" && path === "/session") return json(session);
      if (path === "/login") {
        const { email } = JSON.parse(String(init.body));
        if (email !== "sam@example.com") return json({ ok: false, errors: { email: "No such account." } }, 422);
        const account = { id: "acct_1", email, name: "Sam", company: "F", createdAt: "" };
        session = { account, apps: [{ id: "one" }] };
        return json({ ok: true, value: account });
      }
      if (path === "/logout") {
        session = { account: null, apps: [] };
        return new Response(null, { status: 204 });
      }
      if (path === "/apps/a%2Fb/rotate") return new Response(null, { status: 204 });
      return json({ error: "boom" }, 500);
    }) as typeof globalThis.fetch;
    return { fetch, calls };
  }

  it("sends credentials, reads the session back after each change, and surfaces field errors", async () => {
    const srv = server();
    const h = httpAccountService("https://accounts.example/v1/", srv.fetch);
    const bad = await h.logIn({ email: "x@example.com", password: "p" });
    expect(bad).toEqual({ ok: false, errors: { email: "No such account." } });
    const good = await h.logIn({ email: "sam@example.com", password: "p" });
    expect(good.ok).toBe(true);
    expect(h.snapshot()).toMatchObject({ account: { id: "acct_1" }, apps: [{ id: "one" }] });
    await h.rotateKeys("a/b");
    await h.logOut();
    expect(h.snapshot().account).toBeNull();
    expect(srv.calls).toEqual([
      "GET /session include",
      "POST /login include",
      "GET /session include",
      "POST /login include",
      "GET /session include",
      "POST /apps/a%2Fb/rotate include",
      "GET /session include",
      "POST /logout include",
      "GET /session include",
    ]);
  });

  it("turns a server error or a network failure into a form error", async () => {
    const srv = server();
    expect(await httpAccountService("https://accounts.example/v1", srv.fetch).createApp({ name: "x", origins })).toEqual({
      ok: false,
      errors: { form: "The account service answered 500." },
    });
    const down = httpAccountService("https://accounts.example/v1", (async () => {
      throw new TypeError("network");
    }) as typeof fetch);
    expect((await down.signUp(person)).ok).toBe(false);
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
