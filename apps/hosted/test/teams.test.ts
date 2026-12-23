import { describe, expect, it } from "vitest";
import { parsePlans } from "../src/plans";
import { vault } from "../src/secrets";
import { appBody, KEY, live, manifest, PLANS, setup } from "./setup";

describe("teams", () => {
  it("invites, joins, and holds each role to what it may do", async () => {
    const x = await setup();
    const ana = await x.person("Ana");
    await ana("/apps/new", appBody);
    expect((await ana("/team/invite", { email: "bob@example.com", name: "", role: "viewer" })).errors).toBeUndefined();
    const invite = x.token("bob@example.com");
    expect((await x.browser()("/invite", { token: invite })).value).toEqual({ email: "bob@example.com", role: "viewer", team: "Ana Ltd" });
    // The plan has two seats, and the invitation takes the second.
    expect((await ana("/team/invite", { email: "cy@example.com", name: "", role: "viewer" })).errors.email).toMatch(/room for 2 people/);

    const cy = await x.person("Cy");
    expect((await cy("/team/join", { token: invite })).errors.form).toMatch(/is for bob@example.com/);
    const bob = await x.person("Bob", false);
    const joined = await bob("/team/join", { token: invite });
    expect(joined.state).toMatchObject({ account: { company: "Ana Ltd" }, hosted: { role: "viewer", verified: true, owner: { name: "Ana", you: false } } });
    expect(joined.state.apps.map((a) => a.id)).toEqual(["ledgerly"]);
    expect(JSON.stringify(joined.state)).not.toContain("sk_live");

    for (const [path, body] of [
      ["/apps/ledgerly/secret", {}],
      ["/apps/ledgerly/rotate", {}],
      ["/apps/ledgerly/delete", {}],
      ["/apps/ledgerly/general", appBody],
      ["/apps/ledgerly/contract", { model: null }],
      ["/apps/ledgerly/push", { manifest }],
      ["/apps/new", { ...appBody, name: "Other" }],
      ["/team/invite", { email: "z@example.com", name: "", role: "admin" }],
      ["/billing/checkout", { plan: "team" }],
      ["/billing/portal", {}],
    ] as const)
      expect([path, (await bob(path, body)).status]).toEqual([path, 403]);

    const member = (await ana("/state")).state.members[0];
    expect(member).toMatchObject({ email: "bob@example.com", status: "active" });
    // Nobody can raise their own role, and an owner cannot be made by request.
    expect((await bob(`/team/members/${member.id}/role`, { role: "admin" })).status).toBe(403);
    expect((await ana(`/team/members/${member.id}/role`, { role: "owner" })).status).toBe(400);
    // A new role holds on the next request, with no new login.
    await ana(`/team/members/${member.id}/role`, { role: "developer" });
    expect((await bob("/apps/ledgerly/secret", {})).value).toMatch(/^sk_live_/);
    expect((await bob("/apps/ledgerly/rotate", {})).status).toBe(403);
    await ana(`/team/members/${member.id}/remove`, {});
    const out = await bob("/state");
    expect(out.state).toMatchObject({ account: { company: "Bob Ltd" }, apps: [], hosted: { role: "owner" } });
    expect((await bob("/apps/ledgerly/secret", {})).status).toBe(404);
  });

  it("keeps teams apart, even when they know each other's ids", async () => {
    const x = await setup();
    const ana = await x.person("Ana");
    const eve = await x.person("Eve");
    await ana("/apps/new", appBody);
    const team = (await ana("/state")).state.hosted.team;
    for (const path of ["secret", "rotate", "delete", "general", "contract", "push"])
      expect([path, (await eve(`/apps/ledgerly/${path}`, path === "general" ? appBody : path === "push" ? { manifest } : { model: null })).status]).toEqual([path, 404]);
    expect((await eve("/team/switch", { team })).status).toBe(404);
    expect((await eve("/apps/new", appBody)).errors.name).toMatch(/is taken/);
  });
});

describe("housekeeping and configuration", () => {
  it("sends last week's use on Monday, once, to those who asked", async () => {
    const x = await setup();
    const ana = await x.person("Ana");
    await x.person("Bob");
    const ask = await live(x, ana);
    await ask();
    await ana("/account/notifications", { automationAlerts: true, reviewReminders: true, weeklyUsage: true, productNews: false });
    const before = x.mailer.sent.length;
    x.clock.now = Date.UTC(2026, 11, 14, 8);
    await x.service.housekeeping();
    await x.service.housekeeping();
    expect(x.mailer.sent.slice(before)).toMatchObject([{ to: "ana@example.com", text: expect.stringContaining("ledgerly: 1 requests, 60,000 tokens, 0 stopped by a limit") }]);
  });

  it("refuses plans it could not bill or explain", () => {
    const [start, team] = PLANS;
    expect(() => parsePlans([start, { ...start, id: "b" }])).toThrow(/only one plan can be without/);
    expect(() => parsePlans([{ ...start, models: ["gpt-4o-mini"] }])).toThrow(/is not one of/);
    expect(() => parsePlans([team, { ...team, id: "b" }])).toThrow(/same stripePrice/);
    expect(() => vault("short")).toThrow(/32 random bytes/);
  });

  it("binds a sealed key to its app", () => {
    const v = vault(KEY);
    const s = v.seal("sk_live_x", "a");
    expect(v.open(s, "a")).toBe("sk_live_x");
    expect(() => v.open(s, "b")).toThrow();
  });
});
