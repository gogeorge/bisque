import { describe, expect, it } from "vitest";
import { appBody, setup, URL_ } from "./setup";

describe("accounts", () => {
  it("signs up, confirms the address, logs out and in, and stores no password or session as sent", async () => {
    const x = await setup();
    const b = x.browser();
    const r = await b("/signup", { name: "Ana", email: " Ana@Example.com ", company: "Ledgerly", password: "correct horse" });
    expect(r.state).toMatchObject({ account: { email: "ana@example.com", company: "Ledgerly" }, hosted: { role: "owner", verified: false } });
    expect((await b("/verify", { token: x.token("ana@example.com") })).state.hosted.verified).toBe(true);
    // Each link works once.
    expect((await b("/verify", { token: x.token("ana@example.com") })).errors.form).toMatch(/expired or was already used/);
    await b("/logout", {});
    expect((await b("/state")).state).toBeNull();
    expect((await b("/login", { email: "ana@example.com", password: "wrong horse" })).errors.password).toMatch(/don't match/);
    expect((await b("/login", { email: "nobody@example.com", password: "wrong horse" })).errors.password).toMatch(/don't match/);
    expect((await b("/login", { email: "ANA@example.com", password: "correct horse" })).state.account.name).toBe("Ana");
    expect(JSON.stringify([await x.db.query("select * from users"), await x.db.query("select * from sessions")])).not.toContain("correct horse");
    expect((await x.browser()("/signup", { name: "A", email: "ana@example.com", company: "L", password: "correct horse" })).errors.email).toMatch(/already an account/);
  });

  it("sets a cookie scripts and other sites cannot use, and refuses changes sent from another origin", async () => {
    const x = await setup();
    const r = await x.service.app.request("/api/signup", {
      method: "POST",
      headers: { origin: URL_, "content-type": "application/json" },
      body: JSON.stringify({ name: "Ana", email: "ana@example.com", company: "L", password: "correct horse" }),
    });
    expect(r.headers.get("set-cookie")).toMatch(/^__Host-bisque=.*HttpOnly.*Secure.*SameSite=Lax/);
    const b = await x.person("Bob");
    expect((await b("/apps/new", appBody, { origin: "https://evil.example" })).status).toBe(403);
    expect((await b("/apps/new", appBody, { origin: "" })).status).toBe(403);
    expect((await b("/state")).state.apps).toEqual([]);
  });

  it("slows down guessing", async () => {
    const x = await setup();
    await x.person("Ana");
    const b = x.browser();
    const tries = [];
    for (let i = 0; i < 12; i++) tries.push((await b("/login", { email: "ana@example.com", password: "nope nope" })).status);
    expect(tries.slice(-2)).toEqual([429, 429]);
    x.clock.now += 16 * 60_000;
    expect((await b("/login", { email: "ana@example.com", password: "correct horse" })).status).toBe(200);
  });

  it("resets a forgotten password, which ends every session, and says the same for an unknown address", async () => {
    const x = await setup();
    const b = await x.person("Ana");
    const other = x.browser();
    expect(await other("/forgot", { email: "nobody@example.com" })).toEqual(await other("/forgot", { email: "ana@example.com" }));
    await expect.poll(() => x.mailer.sent.at(-1)!.subject).toBe("Choose a new password");
    const t = x.token("ana@example.com");
    expect((await other("/reset", { token: t, password: "short" })).errors.password).toMatch(/at least 8/);
    expect((await other("/reset", { token: t, password: "battery staple" })).state.account.name).toBe("Ana");
    expect((await b("/state")).state).toBeNull();
    expect((await other("/reset", { token: t, password: "battery staple 2" })).errors.form).toMatch(/already used/);
    await other("/forgot", { email: "ana@example.com" });
    await expect.poll(() => x.mailer.sent.length).toBe(3);
    x.clock.now += 61 * 60_000;
    expect((await other("/reset", { token: x.token("ana@example.com"), password: "battery staple 3" })).errors.form).toMatch(/expired/);
  });

  it("changes the address only once the new one is confirmed", async () => {
    const x = await setup();
    const b = await x.person("Ana");
    const r = await b("/account/profile", { name: "Ana M", email: "ana@new.example", company: "Ledger" });
    expect(r.value).toMatch(/Open the link/);
    expect(r.state.account).toMatchObject({ name: "Ana M", email: "ana@example.com", company: "Ledger" });
    expect((await b("/verify", { token: x.token("ana@new.example") })).state.account.email).toBe("ana@new.example");
  });
});
