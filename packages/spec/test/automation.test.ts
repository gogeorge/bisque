import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { type Row, scopedTable, serveSql } from "@bisque/ir";
import { buildReference, defineBisque, ref, toManifest, z } from "@bisque/contract";
import {
  automationSteps,
  describeAutomation,
  isDue,
  lastSlot,
  MAX_REPORTED_ROWS,
  runAutomation,
  validateAutomation,
  validateDraft,
  type Automation,
  type AutomationMessage,
  type AutomationState,
  automationFromView,
  pauseAutomation,
  RUN_HISTORY,
  snoozeAutomation,
  type Draft,
} from "../src";

const id = z.string();
const base = {
  app: "tracker",
  resources: {
    cards: {
      fields: {
        id,
        title: z.string().meta({ label: "card" }),
        priority: z.enum(["normal", "high"]),
        status: z.enum(["open", "completed"]),
        created_at: z.iso.datetime().meta({ label: "created" }),
        owner_id: ref("people").nullable(),
      },
      cap: 500,
    },
    people: { fields: { id, name: z.string() } },
  },
  intents: {
    "task.add": { policy: "toast-undo" as const, batch: 10, automate: true, args: z.object({ card_id: id }) },
    "card.complete": { policy: "confirm" as const, args: z.object({ card_id: id }) },
    "card.flag": { policy: "toast-undo" as const, batch: 5, automate: true, label: "Flag card", args: z.object({ card_id: id }) },
  },
  glossary: { critical: 'priority "high"' },
};
const contract = defineBisque({ ...base, automations: { cadence: "day", channels: { email: { label: "email" } }, timeZone: "Europe/Bucharest" } });
const m = toManifest(contract);

const stale: Automation = {
  kind: "automation",
  title: { en: "Critical cards open over a week" },
  schedule: { every: "day" },
  data: {
    scan: "cards",
    where: [
      ["priority", "=", "high"],
      ["status", "!=", "completed"],
      ["created_at", "<", { today: -7 }],
    ],
    select: ["id", "title", "created_at"],
    orderBy: [["created_at", "asc"]],
    limit: 200,
  },
  when: "rows",
  repeat: "new",
  key: "id",
  columns: [{ field: "title" }, { field: "created_at", format: "date" }],
  then: { notify: "email" },
  manifest: { reads: ["cards"], acts: [], channels: ["email"] },
};

const rows = [
  { id: "c1", title: "Ship invoice export", priority: "high", status: "open", created_at: "2026-10-20T08:00:00Z", owner_id: null },
  { id: "c2", title: "New and critical", priority: "high", status: "open", created_at: "2026-11-08T08:00:00Z", owner_id: null },
  { id: "c3", title: "Done already", priority: "high", status: "completed", created_at: "2026-10-01T08:00:00Z", owner_id: null },
  { id: "c4", title: "Not critical", priority: "normal", status: "open", created_at: "2026-10-01T08:00:00Z", owner_id: null },
];

describe("contract: automations", () => {
  it("publishes automations only when declared, so existing hashes hold", () => {
    expect(toManifest(defineBisque({ ...base, intents: {} })).automations).toBeUndefined();
    expect(m.automations).toEqual({ cadence: "day", channels: { email: { label: "email" } }, roles: "*", maxPerUser: 20, timeZone: "Europe/Bucharest" });
    expect(m.intents["task.add"].automate).toBe(true);
    expect("automate" in m.intents["card.complete"]).toBe(false);
  });

  it("refuses automate on confirm intents and without an automations block", () => {
    expect(() =>
      defineBisque({ ...base, intents: { x: { policy: "confirm", automate: true, args: z.object({}) } }, automations: { cadence: "day", channels: { email: {} } } }),
    ).toThrow(/cannot run unattended/);
    expect(() => defineBisque(base)).toThrow(/automate needs an automations block/);
    expect(() => defineBisque({ ...base, automations: { cadence: "day", channels: { email: {} }, timeZone: "Mars/Olympus" } })).toThrow(/IANA/);
  });

  it("tells the model about channels and automatable intents", () => {
    const text = buildReference(m);
    expect(text).toContain("automations: checked once a day, in the morning (Europe/Bucharest)");
    expect(text).toContain("channel email: email (delivers to the automation's owner only)");
    expect(text).toContain("intent task.add [toast-undo, batch ≤ 10, automatable]");
  });
});

describe("validateAutomation", () => {
  it("accepts the critical-cards alert", () => {
    const v = validateAutomation(stale, m, { role: "member" });
    expect(v.problems).toEqual([]);
    expect(v.ok).toBe(true);
  });

  it("is off when the contract declares no automations", () => {
    const bare = toManifest(defineBisque({ ...base, intents: {} }));
    expect(validateAutomation(stale, bare, { role: "owner" }).problems[0].code).toBe("deferred");
  });

  it("returns structured problems the model can repair", () => {
    const bad = {
      ...stale,
      schedule: { every: "day", at: 9 },
      key: "nope",
      columns: [{ field: "owner_name" }],
      then: { notify: "sms" },
      manifest: { reads: ["cards", "people"], acts: [], channels: ["sms"] },
    };
    const paths = validateAutomation(bad, m, { role: "member" }).problems.map((p) => p.path);
    expect(paths).toEqual(expect.arrayContaining(["schedule.at", "key", "columns.0.field", "then.notify", "manifest.reads"]));
  });

  it("only lets marked intents run unattended", () => {
    const act = (intent: string) => ({ ...stale, then: { intent, args: { card_id: { field: "id" } } }, manifest: { reads: ["cards"], acts: [intent], channels: [] } });
    expect(validateAutomation(act("task.add"), m, { role: "member" }).ok).toBe(true);
    expect(validateAutomation(act("card.complete"), m, { role: "member" }).problems).toContainEqual(expect.objectContaining({ path: "then.intent", code: "role_denied" }));
  });

  it("refuses addresses, HTML and params", () => {
    const v = validateAutomation({ ...stale, title: { en: "mail to <b>boss</b>" }, data: { ...stale.data, where: [["priority", "=", { param: "p" }]] } }, m, { role: "member" });
    expect(v.problems.map((p) => p.code)).toEqual(expect.arrayContaining(["unsafe_text", "unknown_param"]));
  });

  it("respects automations.roles", () => {
    const only = toManifest(defineBisque({ ...base, automations: { cadence: "day", channels: { email: {} }, roles: ["admin"] } }));
    expect(validateAutomation(stale, only, { role: "member" }).problems).toContainEqual(expect.objectContaining({ code: "role_denied" }));
  });

  it("points views that ask for schedules at automations", () => {
    const v = validateDraft({ kind: "spec", schedule: "daily" }, m, { role: "member" });
    expect(v.problems.find((p) => p.code === "deferred")?.message).toMatch(/automations/);
  });
});

describe("describeAutomation", () => {
  it("writes the card text from code", () => {
    const d = describeAutomation(stale, m);
    expect(d.title).toBe("Critical cards open over a week");
    expect(d.lines[0]).toBe("Every morning, checks: cards where priority is high where status is not completed where created is more than 7 days ago, listing card, created.");
    expect(d.lines[1]).toBe("If any row is new since last time, sends them to you by email.");
    expect(d.changes).toEqual(["Sends email to you only"]);
  });
});

describe("schedule", () => {
  const at = (iso: string) => new Date(iso);
  it("finds the last slot in the host's time zone", () => {
    // 2026-11-09 is a Monday; 05:30Z is 07:30 in Bucharest.
    expect(lastSlot({ every: "week", on: "fri" }, at("2026-11-09T05:30:00Z"), "Europe/Bucharest")).toBe("2026-11-06T00");
    expect(lastSlot({ every: "day", at: 9 }, at("2026-11-09T05:30:00Z"), "Europe/Bucharest")).toBe("2026-11-08T09");
    expect(lastSlot({ every: "weekday" }, at("2026-11-08T12:00:00Z"))).toBe("2026-11-06T00");
    expect(lastSlot({ every: "month", day: 1 }, at("2026-11-09T05:30:00Z"))).toBe("2026-11-01T00");
  });

  it("is due once per slot and waits for the first slot after creation", () => {
    const s = { every: "day" } as const;
    expect(isDue(s, { now: at("2026-11-09T06:00:00Z"), createdAt: "2026-11-08T10:00:00Z" })).toBe(true);
    expect(isDue(s, { now: at("2026-11-09T06:00:00Z"), createdAt: "2026-11-09T05:00:00Z" })).toBe(false);
    expect(isDue(s, { now: at("2026-11-09T18:00:00Z"), createdAt: "2026-11-01T00:00:00Z", lastRunAt: "2026-11-09T06:00:00Z" })).toBe(false);
    // A missed day catches up once.
    expect(isDue(s, { now: at("2026-11-12T06:00:00Z"), createdAt: "2026-11-01T00:00:00Z", lastRunAt: "2026-11-09T06:00:00Z" })).toBe(true);
  });
});

describe("runAutomation", () => {
  const now = new Date("2026-11-09T06:00:00Z");
  const load = async (r: string) => (r === "cards" ? rows : []);

  it("emails new matching rows once, then stays quiet", async () => {
    const sent: AutomationMessage[] = [];
    const notify = async (msg: AutomationMessage) => void sent.push(msg);
    const first = await runAutomation({ id: "a1", role: "member", automation: stale, createdAt: "2026-11-01T00:00:00Z" }, { manifest: m, now, load, notify });
    expect(first.ran).toBe(true);
    expect(first.state).toMatchObject({ lastStatus: "sent", lastCount: 1, seen: ["c1"] });
    expect(sent[0]).toMatchObject({ channel: "email", automationId: "a1", title: "Critical cards open over a week", matched: 1, more: 0 });
    expect(sent[0].rows.map((r) => r.id)).toEqual(["c1"]);
    expect(sent[0].columns.map((c) => c.label)).toEqual(["card", "created"]);

    const later = new Date("2026-11-10T06:00:00Z");
    const second = await runAutomation(
      { id: "a1", role: "member", automation: stale, createdAt: "2026-11-01T00:00:00Z", state: first.state },
      { manifest: m, now: later, load, notify },
    );
    expect(second.state.lastStatus).toBe("quiet");
    expect(sent.length).toBe(1);

    const notDue = await runAutomation(
      { id: "a1", role: "member", automation: stale, createdAt: "2026-11-01T00:00:00Z", state: second.state },
      { manifest: m, now: later, load, notify },
    );
    expect(notDue.ran).toBe(false);
  });

  it("runs an automatable intent per new row and retries failures", async () => {
    const auto = { ...stale, then: { intent: "task.add", args: { card_id: { field: "id" } } }, manifest: { reads: ["cards"], acts: ["task.add"], channels: [] } };
    const calls: unknown[] = [];
    const out = await runAutomation(
      { id: "a2", role: "member", automation: auto, createdAt: "2026-11-01T00:00:00Z" },
      {
        manifest: m,
        now,
        load,
        act: async (intent, args) => {
          calls.push({ intent, args });
          return { ok: false, message: "db down" };
        },
      },
    );
    expect(calls).toEqual([{ intent: "task.add", args: { card_id: "c1" } }]);
    expect(out.state).toMatchObject({ lastStatus: "error", lastCount: 0, seen: [] });
  });

  it("reports at most MAX_REPORTED_ROWS a run, and the rest on the next run", async () => {
    const many = Array.from({ length: MAX_REPORTED_ROWS + 7 }, (_, i) => ({
      ...rows[0],
      id: `m${String(i).padStart(3, "0")}`,
      created_at: `2026-10-01T${String(i % 24).padStart(2, "0")}:00:00Z`,
    }));
    const sent: AutomationMessage[] = [];
    const run = (state?: AutomationState, at = now) =>
      runAutomation(
        { id: "a5", role: "member", automation: stale, createdAt: "2026-11-01T00:00:00Z", ...(state ? { state } : {}) },
        { manifest: m, now: at, load: async () => many, notify: async (msg) => void sent.push(msg) },
      );
    const first = await run();
    expect(sent[0]).toMatchObject({ matched: MAX_REPORTED_ROWS + 7, more: 7 });
    expect(sent[0].rows.length).toBe(MAX_REPORTED_ROWS);
    await run(first.state, new Date("2026-11-10T06:00:00Z"));
    expect(sent[1].rows.length).toBe(7);
    expect(new Set([...sent[0].rows, ...sent[1].rows].map((r) => r.id)).size).toBe(MAX_REPORTED_ROWS + 7);
  });

  it("repeat all reports every match each run; when always sends a digest even with none", async () => {
    const sent: AutomationMessage[] = [];
    const notify = async (msg: AutomationMessage) => void sent.push(msg);
    const every = { ...stale, repeat: "all" as const };
    const a = await runAutomation({ id: "a6", role: "member", automation: every, createdAt: "2026-11-01T00:00:00Z" }, { manifest: m, now, load, notify });
    await runAutomation(
      { id: "a6", role: "member", automation: every, createdAt: "2026-11-01T00:00:00Z", state: a.state },
      { manifest: m, now: new Date("2026-11-10T06:00:00Z"), load, notify },
    );
    expect(sent.map((x) => x.rows.map((r) => r.id))).toEqual([["c1"], ["c1"]]);

    const digest = { ...stale, when: "always" as const };
    const quiet = await runAutomation({ id: "a7", role: "member", automation: digest, createdAt: "2026-11-01T00:00:00Z" }, { manifest: m, now, load: async () => [], notify });
    expect(quiet.state.lastStatus).toBe("sent");
    expect(sent.at(-1)).toMatchObject({ automationId: "a7", matched: 0, rows: [] });
  });

  it("fails clearly when a rule notifies and the host passed no sender", async () => {
    const out = await runAutomation({ id: "a8", role: "member", automation: stale, createdAt: "2026-11-01T00:00:00Z" }, { manifest: m, now, load });
    expect(out.state.lastStatus).toBe("error");
    expect(out.state.lastMessage).toMatch(/no channel sender/);
  });

  it("runs the query where the data lives when the host passes query instead of load", async () => {
    const db = new DatabaseSync(":memory:");
    db.exec("create table cards (tenant text, id text, title text, priority text, status text, created_at text, owner_id text)");
    const insert = db.prepare("insert into cards values (?, ?, ?, ?, ?, ?, ?)");
    for (const r of rows) insert.run("t1", r.id, r.title, r.priority, r.status, r.created_at, r.owner_id);
    insert.run("t2", "x9", "Another tenant's", "high", "open", "2026-01-01T00:00:00Z", null);
    const asked: { today: string }[] = [];
    const sent: AutomationMessage[] = [];
    const out = await runAutomation(
      { id: "a9", role: "member", automation: stale, createdAt: "2026-11-01T00:00:00Z" },
      {
        manifest: m,
        now,
        notify: async (msg) => void sent.push(msg),
        query: (ir, ctx) => {
          asked.push(ctx);
          return serveSql(
            { ir, today: ctx.today },
            {
              manifest: m,
              role: "member",
              dialect: "sqlite",
              from: (r) => scopedTable(r, { tenant: "t1" }),
              query: async (text, values) => db.prepare(text).all(...(values as never[])) as Row[],
            },
          );
        },
      },
    );
    // 06:00Z is 08:00 in Bucharest: the owner's date, not UTC's, is "today".
    expect(asked).toEqual([{ today: "2026-11-09" }]);
    expect(out.state).toMatchObject({ lastStatus: "sent", seen: ["c1"] });
    expect(sent[0].rows.map((r) => r.id)).toEqual(["c1"]);
  });

  it("is an error, not a crash, when the host passes neither load nor query", async () => {
    const out = await runAutomation({ id: "a10", role: "member", automation: stale, createdAt: "2026-11-01T00:00:00Z" }, { manifest: m, now, notify: async () => {} });
    expect(out.state).toMatchObject({ lastStatus: "error", lastMessage: expect.stringMatching(/load or query/) });
  });

  it("marks a rule broken when the contract no longer allows it", async () => {
    const only = toManifest(defineBisque({ ...base, automations: { cadence: "day", channels: { email: {} }, roles: ["admin"] } }));
    const out = await runAutomation({ id: "a3", role: "member", automation: stale, createdAt: "2026-11-01T00:00:00Z" }, { manifest: only, now, load, notify: async () => {} });
    expect(out.ran).toBe(false);
    expect(out.state.lastStatus).toBe("broken");
  });
});

describe("workflows", () => {
  const flow = (then: Automation["then"], acts: string[], channels: string[]): Automation => ({ ...stale, then, manifest: { reads: ["cards"], acts, channels } });
  const add = { intent: "task.add", args: { card_id: { field: "id" } } };
  const flag = { intent: "card.flag", args: { card_id: { field: "id" } } };
  const ok = flow([add, flag, { notify: "email" }], ["task.add", "card.flag"], ["email"]);

  it("accepts intents in order followed by one message", () => {
    expect(validateAutomation(ok, m, { role: "member" }).problems).toEqual([]);
    expect(automationSteps(stale)).toEqual([{ notify: "email" }]);
  });

  it("keeps the message last, single, and the manifest exact", () => {
    const first = validateAutomation(flow([{ notify: "email" }, add], ["task.add"], ["email"]), m, { role: "member" });
    expect(first.problems.map((p) => p.message)).toContainEqual(expect.stringMatching(/notify must be the last step/));
    const two = validateAutomation(flow([add, { notify: "email" }, { notify: "email" }], ["task.add"], ["email"]), m, { role: "member" });
    expect(two.problems.map((p) => p.message)).toContainEqual(expect.stringMatching(/at most one message/));
    const order = validateAutomation(flow([add, flag], ["card.flag", "task.add"], []), m, { role: "member" });
    expect(order.problems).toContainEqual(expect.objectContaining({ path: "manifest.acts" }));
    const denied = validateAutomation(flow([add, { intent: "card.complete", args: { card_id: { field: "id" } } }], ["task.add", "card.complete"], []), m, { role: "member" });
    expect(denied.problems).toContainEqual(expect.objectContaining({ path: "then.1.intent", code: "role_denied" }));
  });

  it("never repeats a step when a handler throws or the message fails", async () => {
    const two = [rows[0], { ...rows[0], id: "c9", title: "Second" }];
    const calls: string[] = [];
    let mailUp = false;
    let throwOn = "c9";
    const opts = () => ({
      manifest: m,
      now: new Date("2026-11-09T06:00:00Z"),
      load: async () => two,
      act: async (intent: string, args: Record<string, unknown>) => {
        if (intent === "card.flag" && args.card_id === throwOn) throw new Error("db down");
        calls.push(`${intent} ${args.card_id}`);
        return { ok: true };
      },
      notify: async () => {
        if (!mailUp) throw new Error("smtp refused");
      },
      force: true,
    });
    const first = await runAutomation({ id: "w1", role: "member", automation: ok, createdAt: "2026-11-01T00:00:00Z" }, opts());
    // c1 ran both steps but its message failed; c9 threw at its second step.
    expect(calls).toEqual(["task.add c1", "card.flag c1", "task.add c9"]);
    expect(first.state).toMatchObject({ lastStatus: "error", progress: { c1: 2, c9: 1 }, seen: [] });
    expect(first.state.lastMessage).toMatch(/message failed: smtp refused/);

    mailUp = true;
    throwOn = "";
    calls.length = 0;
    const second = await runAutomation({ id: "w1", role: "member", automation: ok, createdAt: "2026-11-01T00:00:00Z", state: first.state }, opts());
    // Only what was left: c9's flag. c1 is not acted on again; both are reported once.
    expect(calls).toEqual(["card.flag c9"]);
    expect(second.state).toMatchObject({ lastStatus: "sent", lastCount: 2, progress: undefined });
    expect([...(second.state.seen ?? [])].sort()).toEqual(["c1", "c9"]);
  });

  it("describes each step from code", () => {
    const d = describeAutomation(ok, m);
    expect(d.lines[1]).toBe("For each new matching row, runs task.add, then Flag card without asking.");
    expect(d.lines[2]).toMatch(/resumes there on the next run/);
    expect(d.lines[3]).toBe("Then sends you the rows it handled by email.");
    expect(d.changes).toEqual(["task.add for each new row, unattended", "Flag card for each new row, unattended", "Sends email to you only"]);
  });

  it("resumes a row at the step that failed, and reports only finished rows", async () => {
    const now = new Date("2026-11-09T06:00:00Z");
    const twoRows = async (r: string) => (r === "cards" ? [rows[0], { ...rows[0], id: "c5", title: "Second" }] : []);
    const calls: string[] = [];
    const sent: AutomationMessage[] = [];
    let flagWorks = false;
    const act = async (intent: string, args: Record<string, unknown>) => {
      calls.push(`${intent}:${args.card_id}`);
      if (intent === "card.flag" && args.card_id === "c5" && !flagWorks) return { ok: false, message: "locked" };
      return { ok: true };
    };
    const notify = async (msg: AutomationMessage) => void sent.push(msg);
    const first = await runAutomation({ id: "w1", role: "member", automation: ok, createdAt: "2026-11-01T00:00:00Z" }, { manifest: m, now, load: twoRows, act, notify });
    expect(calls).toEqual(["task.add:c1", "card.flag:c1", "task.add:c5", "card.flag:c5"]);
    expect(first.state).toMatchObject({ lastStatus: "error", lastCount: 1, seen: ["c1"], progress: { c5: 1 } });
    expect(sent[0].rows.map((r) => r.id)).toEqual(["c1"]);

    calls.length = 0;
    flagWorks = true;
    const next = await runAutomation(
      { id: "w1", role: "member", automation: ok, createdAt: "2026-11-01T00:00:00Z", state: first.state },
      { manifest: m, now: new Date("2026-11-10T06:00:00Z"), load: twoRows, act, notify },
    );
    // task.add is not run again for c5: it resumes at card.flag.
    expect(calls).toEqual(["card.flag:c5"]);
    expect(next.state).toMatchObject({ lastStatus: "sent", lastCount: 1, seen: ["c1", "c5"] });
    expect(next.state.progress).toBeUndefined();
    expect(sent[1].rows.map((r) => r.id)).toEqual(["c5"]);
  });
});

describe("alerts", () => {
  const now = new Date("2026-11-09T06:00:00Z");
  const day = (n: number) => new Date(now.getTime() + n * 86_400_000);
  const load = async (r: string) => (r === "cards" ? rows : []);
  const failing = async () => {
    throw new Error("mail server down");
  };

  it("tells the owner once when a rule turns broken", async () => {
    const only = toManifest(defineBisque({ ...base, automations: { cadence: "day", channels: { email: {} }, roles: ["admin"] } }));
    const first = await runAutomation({ id: "b1", role: "member", automation: stale, createdAt: "2026-11-01T00:00:00Z" }, { manifest: only, now, load });
    expect(first.alert).toMatchObject({ kind: "broken", automationId: "b1", title: "Critical cards open over a week" });
    const again = await runAutomation(
      { id: "b1", role: "member", automation: stale, createdAt: "2026-11-01T00:00:00Z", state: first.state },
      { manifest: only, now: day(1), load },
    );
    expect(again.alert).toBeUndefined();
  });

  it("tells the owner after three failed runs in a row, once", async () => {
    let state: AutomationState | undefined;
    const alerts: (string | undefined)[] = [];
    for (let i = 0; i < 4; i++) {
      const out = await runAutomation(
        { id: "f1", role: "member", automation: stale, createdAt: "2026-11-01T00:00:00Z", state },
        { manifest: m, now: day(i), load, notify: failing },
      );
      alerts.push(out.alert?.kind);
      state = out.state;
    }
    expect(alerts).toEqual([undefined, undefined, "failing", undefined]);
    expect(state?.failures).toBe(4);
    const ok = await runAutomation(
      { id: "f1", role: "member", automation: stale, createdAt: "2026-11-01T00:00:00Z", state },
      { manifest: m, now: day(4), load, notify: async () => {} },
    );
    expect(ok.state.failures).toBeUndefined();
  });
});

describe("owner controls", () => {
  const now = new Date("2026-11-09T06:00:00Z");
  const load = async () => rows;
  const run = (state: AutomationState | undefined, at = now, force = false) =>
    runAutomation(
      { id: "c1", role: "member", automation: stale, createdAt: "2026-11-01T00:00:00Z", ...(state ? { state } : {}) },
      { manifest: m, now: at, load, notify: async () => {}, force },
    );

  it("a paused rule waits until resumed, but Run now still runs it", async () => {
    const paused = pauseAutomation({}, true);
    expect((await run(paused)).ran).toBe(false);
    expect((await run(paused, now, true)).ran).toBe(true);
    const resumed = pauseAutomation(paused, false);
    expect(resumed.paused).toBeUndefined();
    expect((await run(resumed)).ran).toBe(true);
  });

  it("a snoozed rule waits until the snooze ends, which is capped at 90 days and then cleared", async () => {
    const snoozed = snoozeAutomation({}, new Date("2026-11-12T00:00:00Z"), now);
    expect((await run(snoozed)).ran).toBe(false);
    const later = await run(snoozed, new Date("2026-11-13T06:00:00Z"));
    expect(later.ran).toBe(true);
    expect(later.state.snoozedUntil).toBeUndefined();
    expect(snoozeAutomation({}, new Date("2030-01-01T00:00:00Z"), now).snoozedUntil).toBe("2027-02-07T06:00:00.000Z");
    expect(snoozeAutomation(snoozed, null).snoozedUntil).toBeUndefined();
  });

  it("keeps the latest runs, newest first, bounded", async () => {
    let state: AutomationState = { runs: Array.from({ length: RUN_HISTORY }, (_, i) => ({ at: `old${i}`, status: "quiet" as const, count: 0 })) };
    state = (await run(state, now, true)).state;
    expect(state.runs).toHaveLength(RUN_HISTORY);
    expect(state.runs![0]).toMatchObject({ at: now.toISOString(), status: "sent", count: 1 });
    expect(state.runs!.at(-1)!.at).toBe("old18");
  });
});

describe("subscribing to a view", () => {
  const view = (body: Record<string, unknown>): Draft =>
    ({
      kind: "spec",
      body: { component: "table", title: { en: "Open critical cards" }, ...body },
      manifest: { reads: ["cards"], acts: [] },
      placement: { slot: "home" },
    }) as unknown as Draft;
  const data = { scan: "cards", where: [["priority", "=", "high"]], select: ["id", "title", "created_at"], limit: 200 };

  it("turns a view into a digest of its own query, checked like any automation", () => {
    const r = automationFromView(view({ data, encode: { columns: [{ field: "title" }, { field: "created_at" }] } }), m, {
      role: "member",
      schedule: { every: "week", on: "mon" },
      channel: "email",
    });
    expect(r.problems).toEqual([]);
    expect(r.automation).toMatchObject({ when: "always", repeat: "all", then: { notify: "email" }, columns: [{ field: "title" }, { field: "created_at" }] });
    expect(r.automation!.data.limit).toBe(MAX_REPORTED_ROWS);
  });

  it("refuses views that follow the page, channels the contract lacks, and roles that may not automate", () => {
    const bound = view({
      data: { ...data, where: [["created_at", ">", { param: "since" }]] },
      params: { since: { bind: "host.context.since" } },
      encode: { columns: [{ field: "title" }] },
    });
    expect(automationFromView(bound, m, { role: "member", schedule: { every: "day" }, channel: "email" }).problems[0].message).toMatch(/follows the page/);
    const plain = view({ data, encode: { columns: [{ field: "title" }] } });
    expect(automationFromView(plain, m, { role: "member", schedule: { every: "day" }, channel: "sms" }).automation).toBeUndefined();
    const adminsOnly = toManifest(defineBisque({ ...base, automations: { cadence: "day", channels: { email: {} }, roles: ["admin"] } }));
    expect(automationFromView(plain, adminsOnly, { role: "member", schedule: { every: "day" }, channel: "email" }).automation).toBeUndefined();
  });
});
