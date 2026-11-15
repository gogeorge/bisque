import { z } from "zod";
import { BisqueError, canonicalJson, nest, own, problem, type Problem, type Role } from "@bisque/core";
import { canAutomate, canAutomateIntent, channelLabel, type ContractManifest } from "@bisque/contract";
import { IRSchema, measureOf, runIR, validateIR, zodProblems, type Column, type IR, type QueryResult, type Row } from "@bisque/ir";
import { evalArgs } from "./args";
import { describeDraft, localize } from "./describe";
import { Args, Format, Label, Title, type ArgExpr, type Draft } from "./schema";
import { unsafeTextProblems } from "./validate";

/**
 * Automations: saved rules the host runs on its own server, on a schedule.
 * "Every morning, email me critical cards that have been open for more than
 * a week." An automation is data, like a spec: a query (what to look for),
 * a schedule (when to look), and what to do: tell the owner on a channel the
 * host declared, call an intent the host marked `automate`, or a short
 * workflow of several intents per row followed by one message.
 *
 * Custody is unchanged. The model proposes the rule from the contract; the
 * host's scheduler loads rows, runs the query and delivers, and the rows
 * never leave the host. Delivery is always to the automation's owner: the
 * rule names a channel, never an address.
 */

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export const ScheduleSchema = z.discriminatedUnion("every", [
  z.object({ every: z.literal("hour") }).strict(),
  z.object({ every: z.literal("day"), at: z.number().int().min(0).max(23).optional() }).strict(),
  z.object({ every: z.literal("weekday"), at: z.number().int().min(0).max(23).optional() }).strict(),
  z.object({ every: z.literal("week"), on: z.enum(WEEKDAYS), at: z.number().int().min(0).max(23).optional() }).strict(),
  z.object({ every: z.literal("month"), day: z.number().int().min(1).max(28), at: z.number().int().min(0).max(23).optional() }).strict(),
]);
export type Schedule = z.infer<typeof ScheduleSchema>;

const AutoColumn = z.object({ field: z.string(), label: Label.optional(), format: Format.optional() }).strict();

export const AutomationActionSchema = z.union([
  /** Tell the owner, on a channel the host declares (`email`). */
  z.object({ notify: z.string().max(40) }).strict(),
  /** Call an intent the host marked `automate`, once per reported row. */
  z.object({ intent: z.string().max(80), args: Args }).strict(),
]);
export type AutomationAction = z.infer<typeof AutomationActionSchema>;

/** Most steps in one workflow. */
export const MAX_STEPS = 4;

/**
 * One action, or a workflow: intents run in order for each row, a row moves
 * on only when the step before it succeeded, and an optional last `notify`
 * reports the rows that made it through every step.
 */
export const AutomationThenSchema = z.union([AutomationActionSchema, z.array(AutomationActionSchema).min(1).max(MAX_STEPS)]);

/** An automation's steps as a list, whichever form `then` was written in. */
export function automationSteps(a: Pick<Automation, "then">): AutomationAction[] {
  return Array.isArray(a.then) ? a.then : [a.then];
}

type IntentStep = Extract<AutomationAction, { intent: string }>;
type NotifyStep = Extract<AutomationAction, { notify: string }>;
const isNotify = (s: AutomationAction): s is NotifyStep => "notify" in s;

export const AutomationSchema = z
  .object({
    kind: z.literal("automation"),
    title: Title,
    /** When to look. */
    schedule: ScheduleSchema,
    /** What to look for: the rows this query returns are the rows the automation reports. */
    data: IRSchema,
    /**
     * `rows`: act only when the query returns rows to report.
     * `always`: deliver every time, even "nothing today" (a digest). Notify only.
     */
    when: z.enum(["rows", "always"]),
    /**
     * `new`: report a row once, the first time it matches (needs `key`).
     * `all`: report every matching row every time.
     */
    repeat: z.enum(["new", "all"]),
    /** Output column that identifies a row, for `repeat: "new"`. */
    key: z.string().optional(),
    /** What a notification shows, in order. */
    columns: z.array(AutoColumn).min(1).max(8),
    then: AutomationThenSchema,
    manifest: z
      .object({
        reads: z.array(z.string()).max(12),
        acts: z.array(z.string()).max(MAX_STEPS),
        channels: z.array(z.string()).max(1),
      })
      .strict(),
  })
  .strict();
export type Automation = z.infer<typeof AutomationSchema>;

export type AutomationValidation = { ok: boolean; problems: Problem[]; automation?: Automation; columns: Record<string, Column> };

/** Most rows one run reports or acts on; the rest wait for the next run (`repeat: "new"`) or are counted. */
export const MAX_REPORTED_ROWS = 50;

/**
 * The host-side validator for automations: same authority as
 * `validateDraft` (Invariant 3). The conductor runs it for its repair turn;
 * the composer runs it before Apply; the host's runner runs it again before
 * every run, against the contract and the owner's role as they are then.
 */
export function validateAutomation(input: unknown, m: ContractManifest, opts: { role: Role }): AutomationValidation {
  const out: AutomationValidation = { ok: false, problems: [], columns: {} };
  const P = out.problems;
  if (!m.automations) {
    P.push(problem("", "deferred", "this app does not run automations: it declares no automations block"));
    return out;
  }
  P.push(...unsafeTextProblems(input));
  const parsed = AutomationSchema.safeParse(input);
  if (!parsed.success) {
    P.push(...zodProblems(parsed.error));
    return out;
  }
  const a = parsed.data;
  out.automation = a;
  if (!canAutomate(m, opts.role)) P.push(problem("", "role_denied", `role ${opts.role} cannot create automations`));

  // Schedule: hours only when the host's scheduler runs hourly.
  if (m.automations.cadence === "day") {
    if (a.schedule.every === "hour") P.push(problem("schedule.every", "schema", "this app checks automations once a day; use day, weekday, week or month"));
    if ("at" in a.schedule && a.schedule.at !== undefined) P.push(problem("schedule.at", "schema", "this app checks automations once a day, in the morning; leave out at"));
  }

  // Data: the same query rules as a view, with the owner's role.
  const v = validateIR(a.data, m, { reads: a.manifest.reads, role: opts.role });
  P.push(...nest("data", v.problems));
  out.columns = v.columns;
  for (const r of a.manifest.reads)
    if (!v.touched.includes(r)) P.push(problem("manifest.reads", "unused_read", `declares ${r} but never reads it; list exactly what the query touches`));
  if (v.params.length) P.push(problem("data", "unknown_param", "an automation runs on its own, with no page to follow: use fixed values or {today: n}, not params"));
  if (v.ir) {
    a.columns.forEach((c, i) => {
      if (!v.columns[c.field]) P.push(problem(`columns.${i}.field`, "encode", `"${c.field}" is not a column of the query (columns: ${Object.keys(v.columns).join(", ")})`));
    });
    if (a.key && !v.columns[a.key]) P.push(problem("key", "encode", `"${a.key}" is not a column of the query`));
  }
  if (a.repeat === "new" && !a.key) P.push(problem("key", "schema", 'repeat "new" needs key: the column that identifies a row, such as id'));

  // Steps: declared channels, and intents the host lets run unattended.
  const steps = automationSteps(a);
  const at = (i: number) => (Array.isArray(a.then) ? `then.${i}` : "then");
  const intents = steps.filter((x): x is IntentStep => !isNotify(x));
  const notifies = steps.filter(isNotify);
  if (notifies.length > 1) P.push(problem("then", "schema", "a workflow sends at most one message: keep one notify step"));
  if (notifies.length && !isNotify(steps[steps.length - 1]))
    P.push(problem("then", "schema", "notify must be the last step: it reports the rows that went through the steps before it"));
  if (a.when === "always" && !notifies.length) P.push(problem("when", "schema", 'when "always" is for notifications; an intent runs only for rows'));
  steps.forEach((step, i) => {
    if (isNotify(step)) {
      if (!own(m.automations?.channels, step.notify))
        P.push(problem(`${at(i)}.notify`, "unknown_field", `unknown channel "${step.notify}" (channels: ${Object.keys(m.automations?.channels ?? {}).join(", ") || "none"})`));
      return;
    }
    const name = step.intent;
    const intent = own(m.intents, name);
    if (!intent) P.push(problem(`${at(i)}.intent`, "unknown_intent", `unknown intent "${name}"`));
    else if (!intent.automate) P.push(problem(`${at(i)}.intent`, "role_denied", `${name} is not marked automate in the contract, so it only runs when a person clicks`));
    else if (!canAutomateIntent(m, opts.role, name)) P.push(problem(`${at(i)}.intent`, "role_denied", `role ${opts.role} cannot use ${name} in an automation`));
    if (intent) {
      const props = Object.keys((intent.args.properties ?? {}) as Record<string, unknown>);
      const required = (intent.args.required ?? []) as string[];
      for (const k of Object.keys(step.args)) if (!props.includes(k)) P.push(problem(`${at(i)}.args.${k}`, "schema", `unknown argument "${k}" (arguments: ${props.join(", ")})`));
      for (const r of required) if (!(r in step.args)) P.push(problem(`${at(i)}.args`, "schema", `missing argument "${r}"`));
      for (const [k, e] of Object.entries(step.args)) argProblems(e, `${at(i)}.args.${k}`, v.columns, P);
    }
  });
  const acts = [...new Set(intents.map((x) => x.intent))];
  const channels = notifies.map((x) => x.notify);
  if (a.manifest.acts.join() !== acts.join())
    P.push(problem("manifest.acts", "undeclared_act", `manifest.acts must be ${JSON.stringify(acts)}: the intents the steps call, in order`));
  if (a.manifest.channels.join() !== channels.join()) P.push(problem("manifest.channels", "undeclared_act", `manifest.channels must be ${JSON.stringify(channels)}`));

  if (!a.title[m.defaultLocale]) P.push(problem("title", "locale", `title needs a ${m.defaultLocale} entry`));
  out.ok = P.length === 0;
  return out;
}

function argProblems(e: ArgExpr, path: string, columns: Record<string, Column>, P: Problem[]) {
  if ("field" in e && !columns[e.field]) P.push(problem(path, "encode", `"${e.field}" is not a column of the query`));
  if ("input" in e || "param" in e) P.push(problem(path, "schema", "an automation has no inputs or params; use field, literal, today or template"));
  if ("template" in e) for (const m of e.template.matchAll(/\{([^}]+)\}/g)) if (!columns[m[1]]) P.push(problem(path, "encode", `"${m[1]}" is not a column of the query`));
  if ("list" in e) e.list.forEach((x, i) => argProblems(x, `${path}.list.${i}`, columns, P));
}

// ── Words ─────────────────────────────────────────────────────────────────

const DAY_NAMES: Record<Weekday, string> = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };
const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;

/** "Every Monday at 09:00 (Europe/Bucharest)", "Every weekday morning". */
export function describeSchedule(s: Schedule, m: ContractManifest): string {
  if (s.every === "hour") return "Every hour";
  const hour = "at" in s ? s.at : undefined;
  const daily = m.automations?.cadence !== "hour";
  const when = hour === undefined && daily ? " morning" : ` at ${String(hour ?? 0).padStart(2, "0")}:00 (${m.automations?.timeZone ?? "UTC"})`;
  switch (s.every) {
    case "day":
      return when === " morning" ? "Every morning" : `Every day${when}`;
    case "weekday":
      return `Every weekday${when}`;
    case "week":
      return `Every ${DAY_NAMES[s.on]}${when}`;
    case "month":
      return `On the ${ordinal(s.day)} of every month${when === " morning" ? ", in the morning" : when}`;
  }
}

/** The automation's query as a table: for the card text and the composer's preview. */
export function automationAsDraft(a: Automation): Draft {
  return {
    kind: "spec",
    body: { component: "table", title: a.title, data: a.data, encode: { columns: a.columns } },
    manifest: { reads: a.manifest.reads, acts: [] },
    placement: { slot: "automation" },
  };
}

export type AutomationDescription = { title: string; lines: string[]; reads: string[]; changes: string[] };

/**
 * The card text, generated by code (Invariant 4): what it looks for, when,
 * and what it does. The model never writes it.
 */
export function describeAutomation(a: Automation, m: ContractManifest, opts: { locale?: string } = {}): AutomationDescription {
  const locale = opts.locale ?? m.defaultLocale;
  const d = describeDraft(automationAsDraft(a), m, { locale });
  const looks = d.lines[0].replace(/\.$/, "");
  const lines = [`${describeSchedule(a.schedule, m)}, checks: ${looks.charAt(0).toLowerCase()}${looks.slice(1)}.`];
  const changes: string[] = [];
  const steps = automationSteps(a);
  const notify = steps.find(isNotify);
  const intents = steps.filter((x): x is IntentStep => !isNotify(x));
  const each = a.repeat === "new" ? "new " : "";
  const labelOf = (name: string) => {
    const i = own(m.intents, name);
    return typeof i?.label === "string" ? i.label : i?.label ? localize(i.label, locale, m.defaultLocale) : name;
  };
  if (intents.length) {
    const labels = intents.map((x) => labelOf(x.intent));
    lines.push(`For each ${each}matching row, runs ${labels.join(", then ")} without asking.`);
    if (intents.length > 1) lines.push("A row goes to the next step only when the one before it succeeded; one that fails resumes there on the next run.");
    for (const l of labels) changes.push(`${l} for each ${each}row, unattended`);
  }
  if (notify) {
    const ch = channelLabel(m, notify.notify);
    if (intents.length) lines.push(`${a.when === "always" ? "Every time, even when there were none, sends" : "Then sends"} you the rows it handled by ${ch}.`);
    else if (a.when === "always")
      lines.push(`Sends you ${a.repeat === "new" ? "the rows that are new since last time" : "the matching rows"} by ${ch} every time, even when there are none.`);
    else lines.push(`If ${a.repeat === "new" ? "any row is new since last time" : "any rows match"}, sends ${a.repeat === "new" ? "them" : "them all"} to you by ${ch}.`);
    changes.push(`Sends ${ch} to you only`);
  }
  if (a.repeat === "new") lines.push("A row is reported once, the first time it matches.");
  const cap = Math.min(MAX_REPORTED_ROWS, ...intents.map((x) => own(m.intents, x.intent)?.batch ?? 1));
  lines.push(`At most ${cap} ${cap === 1 ? "row" : "rows"} per run.`);
  return { title: localize(a.title, locale, m.defaultLocale), lines, reads: d.reads, changes };
}

// ── Schedule ──────────────────────────────────────────────────────────────

type Local = { date: string; hour: number; weekday: Weekday };

function localParts(at: Date, timeZone: string): Local {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23", weekday: "short" });
  const parts = Object.fromEntries(f.formatToParts(at).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) % 24, weekday: parts.weekday.toLowerCase().slice(0, 3) as Weekday };
}

function shiftDate(date: string, days: number): { date: string; weekday: Weekday } {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return { date: d.toISOString().slice(0, 10), weekday: WEEKDAYS[(d.getUTCDay() + 6) % 7] };
}

/** `YYYY-MM-DDTHH` of the most recent scheduled run at or before `now`, in the host's zone. */
export function lastSlot(s: Schedule, now: Date, timeZone = "UTC"): string {
  const here = localParts(now, timeZone);
  const key = (date: string, hour: number) => `${date}T${String(hour).padStart(2, "0")}`;
  if (s.every === "hour") return key(here.date, here.hour);
  const at = s.at ?? 0;
  for (let back = 0; back < 40; back++) {
    const { date, weekday } = shiftDate(here.date, -back);
    if (back === 0 && here.hour < at) continue;
    const ok =
      s.every === "day" ||
      (s.every === "weekday" && !["sat", "sun"].includes(weekday)) ||
      (s.every === "week" && weekday === s.on) ||
      (s.every === "month" && Number(date.slice(8, 10)) === s.day);
    if (ok) return key(date, at);
  }
  return key(here.date, at);
}

/**
 * Whether an automation should run now: its most recent slot is later than
 * its last run (or, before its first run, than when it was created). A
 * scheduler that ticks late or misses a tick catches up once, not once per
 * missed slot.
 */
export function isDue(s: Schedule, opts: { now: Date; lastRunAt?: string | null; createdAt: string; timeZone?: string }): boolean {
  const tz = opts.timeZone ?? "UTC";
  const slot = lastSlot(s, opts.now, tz);
  const since = localParts(new Date(opts.lastRunAt ?? opts.createdAt), tz);
  // Created during the current slot's hour counts as already seen: the first run waits for the next slot.
  return `${since.date}T${String(since.hour).padStart(2, "0")}` < slot;
}

// ── Running ───────────────────────────────────────────────────────────────

/** What the host keeps per automation between runs. */
export type AutomationState = {
  lastRunAt?: string;
  /** Keys already reported, newest last; bounded. */
  seen?: string[];
  lastStatus?: "sent" | "acted" | "quiet" | "broken" | "error";
  lastMessage?: string;
  lastCount?: number;
  /** Workflow rows that stopped at a failed step: row key → index of the step to resume at. */
  progress?: Record<string, number>;
  /** Runs in a row that ended in "error"; reset by any run that does not. */
  failures?: number;
  /** The owner paused the rule: it does not run until they resume it. */
  paused?: boolean;
  /** The owner snoozed the rule: it does not run before this time (ISO). */
  snoozedUntil?: string;
  /** The latest runs, newest first, for the owner to see what the rule did. */
  runs?: AutomationRun[];
};

export type AutomationRun = { at: string; status: NonNullable<AutomationState["lastStatus"]>; count: number; message?: string };

/** Runs kept in `state.runs`. */
export const RUN_HISTORY = 20;

/** The state with the rule paused or resumed. Resuming also ends a snooze. */
export function pauseAutomation(state: AutomationState, paused: boolean): AutomationState {
  const { snoozedUntil: _, ...rest } = state;
  return paused ? { ...state, paused: true } : { ...rest, paused: undefined };
}

/** The state with the rule snoozed until a time (at most 90 days away), or the snooze ended with null. */
export function snoozeAutomation(state: AutomationState, until: Date | null, now = new Date()): AutomationState {
  if (!until) return { ...state, snoozedUntil: undefined };
  const latest = new Date(now.getTime() + 90 * 86_400_000);
  return { ...state, snoozedUntil: (until > latest ? latest : until).toISOString() };
}

/** Runs in a row that must fail before the owner is told. */
export const ALERT_AFTER_FAILURES = 3;

/**
 * Something the owner should hear about, returned once per episode: when a
 * rule turns broken, and when it has failed ALERT_AFTER_FAILURES runs in a
 * row. The host delivers it to the owner however it likes (it is not the
 * automation's own channel, which an intent-only rule does not have).
 */
export type AutomationAlert = { kind: "broken" | "failing"; automationId: string; title: string; message: string };

/** One delivery, for the host's channel to render. Rows are the host's own, and go only to the owner. */
export type AutomationMessage = {
  channel: string;
  automationId: string;
  title: string;
  /** The card text, so the message says why it was sent. */
  lines: string[];
  columns: { field: string; label: string; format?: string }[];
  rows: Row[];
  /** Matching rows in all, before `repeat` and the per-run cap. */
  matched: number;
  /** Rows not shown because of the per-run cap. */
  more: number;
};

export type RunnableAutomation = {
  id: string;
  /** The owner's role at run time, from the host, never from the automation. */
  role: Role;
  automation: unknown;
  createdAt: string;
  state?: AutomationState;
};

export type RunAutomationOptions = {
  manifest: ContractManifest;
  now?: Date;
  /** Rows of one resource for the owner, scoped and capped by the host, as for `serveQuery`. */
  load?: (resource: string) => Promise<Row[]>;
  /**
   * Instead of `load`: runs the automation's query where the data lives, as
   * the owner, e.g. `(ir, { today }) => serveSql({ ir, today }, { manifest, role, from, query })`.
   * Nothing is loaded whole, so this suits tables too large for `load`.
   */
  query?: (ir: IR, ctx: { today: string }) => Promise<QueryResult>;
  /** Delivers a message on one of the contract's channels, to the owner. */
  notify?: (message: AutomationMessage) => Promise<void>;
  /** Calls an intent as the owner, through the host's own write path. */
  act?: (intent: string, args: Record<string, unknown>) => Promise<{ ok: boolean; message?: string }>;
  /** Run even if not due (a "Run now" button). */
  force?: boolean;
  locale?: string;
};

export type RunOutcome = { ran: boolean; state: AutomationState; problems?: Problem[]; alert?: AutomationAlert };

const MAX_SEEN = 2000;

/** The `load` path: every touched resource in memory, then the in-memory executor. */
async function loadAndRun(ir: IR, m: ContractManifest, today: string, load: RunAutomationOptions["load"]): Promise<QueryResult> {
  if (!load) throw new BisqueError("pass load or query to runAutomation");
  const touched = [ir.scan, ...(ir.join ?? []).map((j) => j.to)];
  const loaded = new Map<string, Row[]>();
  await Promise.all(touched.map(async (res) => loaded.set(res, await load(res))));
  return runIR(
    ir,
    (res) => {
      const rows = loaded.get(res);
      if (!rows) throw new BisqueError(`resource ${res} was not loaded`);
      return rows;
    },
    { manifest: m, today },
  );
}

/**
 * Runs one automation if it is due, on the host's server. Re-validates it
 * against the contract and role as they are now; a rule that no longer
 * fits is marked broken and does nothing. Returns the state to store.
 */
export async function runAutomation(r: RunnableAutomation, opts: RunAutomationOptions): Promise<RunOutcome> {
  const out = await runOnce(r, opts);
  const s0 = out.state;
  if (out.ran && s0.lastStatus) {
    const run: AutomationRun = {
      at: s0.lastRunAt ?? (opts.now ?? new Date()).toISOString(),
      status: s0.lastStatus,
      count: s0.lastCount ?? 0,
      ...(s0.lastMessage ? { message: s0.lastMessage } : {}),
    };
    s0.runs = [run, ...(r.state?.runs ?? [])].slice(0, RUN_HISTORY);
  }
  // A snooze that has ended is cleared, so the state says what is true now.
  if (s0.snoozedUntil && new Date(s0.snoozedUntil) <= (opts.now ?? new Date())) s0.snoozedUntil = undefined;
  const before = r.state ?? {};
  const s = out.state;
  if (s.lastStatus === "broken") {
    if (before.lastStatus !== "broken") out.alert = { kind: "broken", automationId: r.id, title: titleOf(r.automation, opts), message: s.lastMessage ?? "" };
    return out;
  }
  if (!out.ran) return out;
  s.failures = s.lastStatus === "error" ? (before.failures ?? 0) + 1 : undefined;
  if (s.failures === ALERT_AFTER_FAILURES) out.alert = { kind: "failing", automationId: r.id, title: titleOf(r.automation, opts), message: s.lastMessage ?? "" };
  return out;
}

function titleOf(a: unknown, opts: RunAutomationOptions): string {
  const m = opts.manifest;
  const t = (a as { title?: unknown } | null)?.title;
  if (t && typeof t === "object") return localize(t as Record<string, string>, opts.locale ?? m.defaultLocale, m.defaultLocale) || "Automation";
  return "Automation";
}

async function runOnce(r: RunnableAutomation, opts: RunAutomationOptions): Promise<RunOutcome> {
  const m = opts.manifest;
  const now = opts.now ?? new Date();
  const state: AutomationState = { ...r.state };
  const v = validateAutomation(r.automation, m, { role: r.role });
  if (!v.ok || !v.automation) {
    return {
      ran: false,
      state: {
        ...state,
        lastStatus: "broken",
        lastMessage: v.problems
          .map((p) => p.message)
          .join("; ")
          .slice(0, 500),
      },
      problems: v.problems,
    };
  }
  const a = v.automation;
  const tz = m.automations?.timeZone ?? "UTC";
  // Paused and snoozed rules wait; "Run now" (force) still runs them, as the owner asked.
  if (!opts.force && state.paused) return { ran: false, state };
  if (!opts.force && state.snoozedUntil && new Date(state.snoozedUntil) > now) return { ran: false, state };
  if (!opts.force && !isDue(a.schedule, { now, lastRunAt: state.lastRunAt, createdAt: r.createdAt, timeZone: tz })) return { ran: false, state };

  const done = (s: Partial<AutomationState>): RunOutcome => ({ ran: true, state: { ...state, ...s, lastRunAt: now.toISOString() } });
  try {
    const today = localParts(now, tz).date;
    const result = opts.query ? await opts.query(a.data, { today }) : await loadAndRun(a.data, m, today, opts.load);

    const keyOf = (row: Row) => (a.key ? String(row[a.key] ?? "") : canonicalJson(row));
    const seen = new Set(state.seen ?? []);
    const fresh = a.repeat === "new" ? result.rows.filter((row) => !seen.has(keyOf(row))) : result.rows;
    const report = fresh.slice(0, MAX_REPORTED_ROWS);
    const nextSeen = a.repeat === "new" ? [...(state.seen ?? []), ...report.map(keyOf)].slice(-MAX_SEEN) : state.seen;

    if (!report.length && a.when === "rows") return done({ lastStatus: "quiet", lastCount: 0, lastMessage: undefined, seen: nextSeen });

    const steps = automationSteps(a);
    const notify = steps.find(isNotify);
    const intents = steps.filter((x): x is IntentStep => !isNotify(x));
    const sendTo = async (rows: Row[]) => {
      if (!notify) return;
      if (!opts.notify) throw new BisqueError("this host has no channel sender");
      const d = describeAutomation(a, m, { locale: opts.locale });
      const columns = a.columns.map((c) => ({
        field: c.field,
        label: c.label ? localize(c.label, opts.locale ?? m.defaultLocale, m.defaultLocale) : columnLabel(v.columns[c.field], c.field),
        format: c.format,
      }));
      await opts.notify({ channel: notify.notify, automationId: r.id, title: d.title, lines: d.lines, columns, rows, matched: result.total, more: fresh.length - rows.length });
    };

    if (!intents.length) {
      await sendTo(report);
      return done({ lastStatus: "sent", lastCount: report.length, lastMessage: undefined, seen: nextSeen, progress: undefined });
    }

    if (!opts.act) throw new BisqueError("this host cannot run intents from automations");
    // The smallest batch of any step bounds how many rows one run takes on.
    const cap = Math.min(...intents.map((x) => own(m.intents, x.intent)?.batch ?? 1), MAX_REPORTED_ROWS);
    const batch = report.slice(0, cap);
    const progress: Record<string, number> = { ...state.progress };
    const failed: string[] = [];
    const finished: Row[] = [];
    const act = async (intent: string, args: Record<string, unknown>) => {
      // A handler that throws is a failed step like one that answers ok: false, so the run keeps what it already did.
      try {
        return await opts.act!(intent, args);
      } catch (e) {
        return { ok: false, message: e instanceof Error ? e.message : String(e) };
      }
    };
    for (const row of batch) {
      const k = keyOf(row);
      // progress[k] === intents.length: every intent ran and only the message is owed, so nothing runs twice.
      let step = progress[k] ?? 0;
      for (; step < intents.length; step++) {
        const res = await act(intents[step].intent, evalArgs(intents[step].args, { row, today }));
        if (!res.ok) {
          failed.push(res.message ?? "failed");
          break;
        }
      }
      if (step < intents.length) progress[k] = step;
      else finished.push(row);
    }
    // Rows that left the query (closed by hand, say) need no resuming.
    const live = new Set(result.rows.map(keyOf));
    for (const k of Object.keys(progress)) if (!live.has(k)) delete progress[k];
    let notifyError: string | undefined;
    if (notify && (finished.length || a.when === "always")) {
      try {
        await sendTo(finished);
      } catch (e) {
        notifyError = e instanceof Error ? e.message : String(e);
      }
    }
    // A row is done once every step ran and its message, if any, went out; until then it waits at the step it reached.
    const delivered = notifyError ? [] : finished;
    for (const row of finished) {
      if (notifyError) progress[keyOf(row)] = intents.length;
      else delete progress[keyOf(row)];
    }
    const seenAfter = a.repeat === "new" ? [...(state.seen ?? []), ...delivered.map(keyOf)].slice(-MAX_SEEN) : state.seen;
    const message = notifyError
      ? `${finished.length} row(s) handled but the message failed: ${notifyError}`
      : failed.length
        ? `${failed.length} of ${batch.length} failed: ${failed[0]}`
        : undefined;
    return done({
      lastStatus: failed.length || notifyError ? "error" : notify && (finished.length || a.when === "always") ? "sent" : "acted",
      lastCount: delivered.length,
      lastMessage: message?.slice(0, 500),
      seen: seenAfter,
      progress: Object.keys(progress).length ? progress : undefined,
    });
  } catch (e) {
    const problems = e instanceof BisqueError ? e.problems : [];
    return { ran: true, state: { ...state, lastRunAt: now.toISOString(), lastStatus: "error", lastMessage: (e instanceof Error ? e.message : String(e)).slice(0, 500) }, problems };
  }
}

function columnLabel(c: Column | undefined, field: string): string {
  if (c?.label) return c.label;
  const base = field.includes(".") ? field.slice(field.indexOf(".") + 1) : field;
  return base.replace(/_/g, " ");
}

/** Text for the conductor's prompt: the automation format. Only sent to hosts that declare automations. */
export const AUTOMATION_GUIDE = `## Automation format (propose_automation.automation)

{
  "kind": "automation",
  "title": { "<locale>": "≤80 chars", ... },
  "schedule": { "every": "day" } | { "every": "weekday" } | { "every": "week", "on": "mon"|"tue"|"wed"|"thu"|"fri"|"sat"|"sun" } | { "every": "month", "day": 1-28 } | { "every": "hour" },
      // add "at": 0-23 (hour) only when the reference says automations are checked every hour
  "data": <query>,                 // same query format as a spec; no params: use { "today": n } for relative dates
  "when": "rows" | "always",       // rows: only when there is something to report; always: a digest every time (notify only)
  "repeat": "new" | "all",         // new: report each row once, the first time it matches; all: every matching row every time
  "key": "<output column that identifies a row, e.g. id>",   // required for repeat "new"
  "columns": [{ "field": col, "label"?: {..}, "format"?: "number"|"money"|"percent"|"date"|"month"|"text" }],   // what the message shows, 1-8
  "then": <step> | [<step>, ...],  // one step, or a workflow of up to 4: intents run in order per row, then at most one notify, last
      // <step>: { "notify": "<channel>" } | { "intent": "<automatable intent>", "args": { "<arg>": <argExpr without input/param> } }
  "manifest": { "reads": [resources the query touches], "acts": [the intents the steps call, in order, no repeats], "channels": [the notify step's channel, if any] }
}
Notifications always go to the user who owns the automation; never ask for or write an address.
"for more than N days" on a date field is ["<field>", "<", { "today": -N }]. Prefer repeat "new" with key "id" for alerts, so the user is told once per row.
"Do X, then email me" is a workflow: [{ "intent": "x", ... }, { "notify": "email" }]; the message lists the rows every intent step succeeded for.`;

/** Equality of two automations as saved data (for "no change" checks). */
export function sameAutomation(a: Automation, b: Automation): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

/**
 * A saved view as a digest automation: "send me this table every Monday".
 * Same query, sent on a schedule to its owner. A view whose filters follow
 * the page (a bound param such as the month on screen) cannot run unattended,
 * since there is no page; it is refused with a reason instead of guessing.
 * The result still goes through validateAutomation, like any proposal.
 */
export function automationFromView(
  d: Draft,
  m: ContractManifest,
  opts: { role: Role; schedule: Schedule; channel: string; locale?: string },
): { automation?: Automation; problems: Problem[] } {
  const body = d.body;
  if (Object.keys(body.params ?? {}).length || JSON.stringify(body.data).includes('"param"'))
    return { problems: [problem("body.params", "context", "this view follows the page or has its own controls, so it cannot run on a schedule; ask for an automation instead")] };
  const columnsOf = (): string[] => {
    if (body.component === "table" || body.component === "grid" || body.component === "actionTable") return body.encode.columns.map((c) => c.field);
    return [...(body.data.groupBy ?? []), ...(body.data.select ?? []), ...(body.data.measures ?? []).map((x) => measureOf(x).as)];
  };
  const automation = {
    kind: "automation",
    title: body.title,
    schedule: opts.schedule,
    data: { ...body.data, limit: Math.min(body.data.limit, MAX_REPORTED_ROWS) },
    when: "always",
    repeat: "all",
    columns: columnsOf()
      .slice(0, 8)
      .map((field) => ({ field })),
    then: { notify: opts.channel },
    manifest: { reads: d.manifest.reads, acts: [], channels: [opts.channel] },
  };
  const v = validateAutomation(automation, m, { role: opts.role });
  return v.ok && v.automation ? { automation: v.automation, problems: [] } : { problems: v.problems };
}
