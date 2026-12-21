import { describe, expect, it } from "vitest";
import { buildReference, defineBisque, ref, toManifest, z } from "@bisquejs/contract";
import {
  automationSteps,
  describeAutomation,
  isDue,
  lastSlot,
  runAutomation,
  validateAutomation,
  validateDraft,
  type Automation,
  type AutomationMessage,
  type AutomationState,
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
    expect(d.lines[0]).toBe("Every morning, checks: cards where priority is high and status is not completed and created is more than 7 days ago, listing card, created.");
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

  it("alerts when a total crosses a threshold, and only then", async () => {
    const threshold = (n: number): Automation => ({
      kind: "automation",
      title: { en: "Too many open critical cards" },
      schedule: { every: "day" },
      data: {
        scan: "cards",
        where: [
          {
            any: [
              ["priority", "=", "high"],
              ["title", "contains", "urgent"],
            ],
          },
          ["status", "=", "open"],
        ],
        measures: [{ count: "*", as: "open" }],
        having: [["open", ">=", n]],
        limit: 1,
      },
      when: "rows",
      repeat: "all",
      columns: [{ field: "open", label: { en: "open critical cards" } }],
      then: { notify: "email" },
      manifest: { reads: ["cards"], acts: [], channels: ["email"] },
    });
    expect(validateAutomation(threshold(2), m, { role: "member" }).problems).toEqual([]);
    const words = describeAutomation(threshold(2), m).lines;
    expect(words[0]).toBe("Every morning, checks: number of cards where (priority is high or card contains “urgent”) and status is open.");
    expect(words[1]).toBe("Only results whose number of cards is at least 2.");
    const sent: AutomationMessage[] = [];
    const notify = async (msg: AutomationMessage) => void sent.push(msg);
    const quiet = await runAutomation({ id: "t1", role: "member", automation: threshold(3), createdAt: "2026-11-01T00:00:00Z" }, { manifest: m, now, load, notify });
    expect(quiet.state.lastStatus).toBe("quiet");
    expect(sent).toHaveLength(0);
    const loud = await runAutomation({ id: "t2", role: "member", automation: threshold(2), createdAt: "2026-11-01T00:00:00Z" }, { manifest: m, now, load, notify });
    expect(loud.state.lastStatus).toBe("sent");
    expect(sent[0].rows).toEqual([{ open: 2 }]);
  });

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

describe("automation scripts (Bisque Turbo)", () => {
  const now = new Date("2026-11-09T06:00:00Z");
  const load = async (r: string) => (r === "cards" ? rows : []);
  const scripted: Automation = {
    ...stale,
    repeat: "all",
    data: { ...stale.data, where: [["status", "=", "open"]] },
    script: "function run(rows, ctx) { var n = rows.length; return { rows: n > (ctx.memory ? ctx.memory.last : 0) ? rows : [], memory: { last: n } }; }",
  };

  it("validates, describes, and needs a run function and an app that takes code", () => {
    expect(validateAutomation(scripted, m, { role: "member" }).problems).toEqual([]);
    expect(describeAutomation(scripted, m).lines.join(" ")).toContain("runs its own code on the rows it found");
    expect(validateAutomation({ ...scripted, script: "rows.filter(Boolean)" }, m, { role: "member" }).problems[0].message).toBe("the script must define function run(rows, ctx)");
    const off = toManifest(defineBisque({ ...base, turbo: false, automations: { cadence: "day", channels: { email: { label: "email" } } } }));
    expect(validateAutomation(scripted, off, { role: "member" }).problems.map((p) => p.message)).toContain("code in automations is turned off in this app");
  });

  it("keeps the script's memory between runs and only the query's own columns of what it returns", async () => {
    const sent: AutomationMessage[] = [];
    const notify = async (msg: AutomationMessage) => void sent.push(msg);
    // A stand-in for runScript from @bisquejs/turbo: it evaluates the rule in plain JS here.
    const script = async (src: string, input: { rows: Record<string, unknown>[]; today: string; memory?: unknown }) => {
      const run = new Function(`${src}; return run;`)() as (rows: unknown[], ctx: unknown) => { rows: Record<string, unknown>[]; memory: unknown };
      const out = run(input.rows, { today: input.today, memory: input.memory ?? null });
      return { rows: out.rows.map((r) => ({ ...r, injected: "<b>" })), memory: out.memory };
    };
    const first = await runAutomation({ id: "s1", role: "member", automation: scripted, createdAt: "2026-11-01T00:00:00Z" }, { manifest: m, now, load, notify, script });
    expect(first.state).toMatchObject({ lastStatus: "sent", lastCount: 3, memory: { last: 3 } });
    expect(Object.keys(sent[0].rows[0])).toEqual(["id", "title", "created_at"]);
    const second = await runAutomation(
      { id: "s1", role: "member", automation: scripted, createdAt: "2026-11-01T00:00:00Z", state: first.state },
      { manifest: m, now: new Date("2026-11-10T06:00:00Z"), load, notify, script },
    );
    expect(second.state).toMatchObject({ lastStatus: "quiet", memory: { last: 3 } });
    const big = async () => ({ rows: [], memory: { x: "y".repeat(70_000) } });
    const tooBig = await runAutomation({ id: "s2", role: "member", automation: scripted, createdAt: "2026-11-01T00:00:00Z" }, { manifest: m, now, load, notify, script: big });
    expect(tooBig.state.lastStatus).toBe("error");
    const none = await runAutomation({ id: "s3", role: "member", automation: scripted, createdAt: "2026-11-01T00:00:00Z" }, { manifest: m, now, load, notify });
    expect(none.state.lastMessage).toBe("this host cannot run automation scripts");
  });
});
