import { z } from "zod";
import { BisqueError, canonicalJson, problem, type Problem, type Role } from "@bisquejs/core";
import { canAutomate, canAutomateIntent, channelLabel, featureOn, resolveFeatures, type ContractManifest } from "@bisquejs/contract";
import { IRSchema, isLeaf, runIR, zodProblems, type Column, type Executor, type IR, type IRCondition, type QueryResult, type Row } from "@bisquejs/ir";
import { evalArgs } from "./args";
import { runView } from "./compute";
import { describeDraft, localize } from "./describe";
import { DeriveSchema, StepSchema, STEPS_MAX } from "./pipeline";
import { Args, CombineSchema, Format, isBoard, Label, Title, type ArgExpr, type BoardSpec, type Draft, type Spec } from "./schema";
import { checkQuery, unsafeTextProblems } from "./validate";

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

/** Most extra parts one message carries: with the automation's own query, a page of 8 cards. */
export const MAX_SECTIONS = 7;
/** Most rows a section shows. */
export const MAX_SECTION_ROWS = 50;

/**
 * More of a page, sent with the message: a query with its merges, computed
 * columns and steps, shown as a short table (a KPI is a table of one row).
 */
export const ReportSectionSchema = z
  .object({
    title: Title,
    data: IRSchema,
    combine: z.array(CombineSchema).max(2).optional(),
    derive: z.array(DeriveSchema).max(8).optional(),
    steps: z.array(StepSchema).max(STEPS_MAX).optional(),
    columns: z.array(AutoColumn).min(1).max(8),
    /** Rows shown; the message says how many more there were. */
    rows: z.number().int().min(1).max(MAX_SECTION_ROWS).optional(),
  })
  .strict();
export type ReportSection = z.infer<typeof ReportSectionSchema>;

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
    /** As on a view: merged queries, computed columns and steps, so a rule can watch a computed number. */
    combine: z.array(CombineSchema).max(2).optional(),
    derive: z.array(DeriveSchema).max(8).optional(),
    steps: z.array(StepSchema).max(STEPS_MAX).optional(),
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
    /**
     * Optional JavaScript (Bisque Turbo), run on the host's server after the
     * query: `function run(rows, { today, memory }) { return rows | { rows, memory } }`.
     * It chooses which of the found rows to report (and may keep up to 64 KB
     * of notes for next run: "only when the count went up since last time").
     * It has no other inputs and can call nothing.
     */
    script: z.string().min(1).max(8000).optional(),
    /** The rest of a page, sent in the same message (needs a notify step): a weekly email of a dashboard. */
    sections: z.array(ReportSectionSchema).max(MAX_SECTIONS).optional(),
    manifest: z
      .object({
        reads: z.array(z.string()).max(24),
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
export function validateAutomation(
  input: unknown,
  m: ContractManifest,
  /** `turbo`: for a proposal, whether the chat has Turbo on (scripts may be behind it). Leave it out for a saved automation. */
  opts: { role: Role; turbo?: boolean },
): AutomationValidation {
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
  const locale = m.defaultLocale;
  const q = { reads: a.manifest.reads, role: opts.role, locale };
  const noParams = (path: string, used: string[]) => {
    if (used.length) P.push(problem(path, "unknown_param", "an automation runs on its own, with no page to follow: use fixed values or {today: n}, not params"));
  };
  const main = checkQuery(a, "", m, q);
  P.push(...main.problems.map((x) => ({ ...x, path: x.path.replace(/^\./, "") })));
  noParams("data", main.params);
  const v = { columns: main.columns, ir: main.ok ? a.data : undefined };
  out.columns = main.columns;
  const touched = new Set(main.touched);
  (a.sections ?? []).forEach((sec, i) => {
    const at = `sections.${i}`;
    const r = checkQuery(sec, at, m, q);
    P.push(...r.problems);
    noParams(`${at}.data`, r.params);
    for (const t of r.touched) touched.add(t);
    if (r.ok)
      sec.columns.forEach((c, j) => {
        if (!r.columns[c.field])
          P.push(problem(`${at}.columns.${j}.field`, "encode", `"${c.field}" is not a column of this section (columns: ${Object.keys(r.columns).join(", ")})`));
      });
    if (!sec.title[m.defaultLocale]) P.push(problem(`${at}.title`, "locale", `title needs a ${m.defaultLocale} entry`));
  });
  for (const r of a.manifest.reads) if (!touched.has(r)) P.push(problem("manifest.reads", "unused_read", `declares ${r} but never reads it; list exactly what the queries touch`));
  if (v.ir) {
    a.columns.forEach((c, i) => {
      if (!v.columns[c.field]) P.push(problem(`columns.${i}.field`, "encode", `"${c.field}" is not a column of the query (columns: ${Object.keys(v.columns).join(", ")})`));
    });
    if (a.key && !v.columns[a.key]) P.push(problem("key", "encode", `"${a.key}" is not a column of the query`));
  }
  if (a.repeat === "new" && !a.key) P.push(problem("key", "schema", 'repeat "new" needs key: the column that identifies a row, such as id'));
  if (a.script !== undefined) {
    const tier = resolveFeatures(m).automationScripts;
    if (tier === "off") P.push(problem("script", "deferred", "code in automations is turned off in this app"));
    else if (opts.turbo !== undefined && !featureOn(resolveFeatures(m), "automationScripts", opts.turbo))
      P.push(problem("script", "deferred", "code in automations needs /turbo in this chat"));
    if (!/\bfunction\s+run\s*\(|\b(?:var|let|const)\s+run\s*=/.test(a.script)) P.push(problem("script", "schema", "the script must define function run(rows, ctx)"));
  }

  // Steps: declared channels, and intents the host lets run unattended.
  const steps = automationSteps(a);
  const at = (i: number) => (Array.isArray(a.then) ? `then.${i}` : "then");
  const intents = steps.filter((x): x is IntentStep => !isNotify(x));
  const notifies = steps.filter(isNotify);
  if (notifies.length > 1) P.push(problem("then", "schema", "a workflow sends at most one message: keep one notify step"));
  if (notifies.length && !isNotify(steps[steps.length - 1]))
    P.push(problem("then", "schema", "notify must be the last step: it reports the rows that went through the steps before it"));
  if (a.when === "always" && !notifies.length) P.push(problem("when", "schema", 'when "always" is for notifications; an intent runs only for rows'));
  if (a.sections?.length && !notifies.length) P.push(problem("sections", "schema", "sections are sent with a message: add a notify step"));
  steps.forEach((step, i) => {
    if (isNotify(step)) {
      if (!m.automations?.channels[step.notify])
        P.push(problem(`${at(i)}.notify`, "unknown_field", `unknown channel "${step.notify}" (channels: ${Object.keys(m.automations?.channels ?? {}).join(", ") || "none"})`));
      return;
    }
    const name = step.intent;
    const intent = m.intents[name];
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

// ── Pages as reports ──────────────────────────────────────────────────────

/** The columns a card shows, for a report section. */
function shownColumns(spec: Spec): { field: string; format?: string }[] {
  const e = spec.encode as Record<string, unknown>;
  const f = (spec.encode as { format?: string }).format;
  const col = (field: unknown, format = f) => (typeof field === "string" ? [{ field, ...(format ? { format } : {}) }] : []);
  switch (spec.component) {
    case "table":
    case "grid":
    case "actionTable":
      return spec.encode.columns.map((c) => ({ field: c.field, ...(c.format ? { format: c.format } : {}) }));
    case "sankey":
      return [...col(e.source, undefined), ...col(e.target, undefined), ...col(e.value)];
    case "bar":
    case "line":
    case "area":
      return [...col(e.x, undefined), ...col(e.series, undefined), ...(Array.isArray(e.y) ? e.y.flatMap((y) => col(y)) : col(e.y))];
    case "pie":
      return [...col(e.label, undefined), ...col(e.value)];
    case "scatter":
      return [...col(e.label, undefined), ...col(e.series, undefined), ...col(e.x, (e.xFormat as string) ?? undefined), ...col(e.y)];
    case "heatmap":
      return [...col(e.y, undefined), ...col(e.x, undefined), ...col(e.value)];
    case "funnel":
      return [...col(e.stage, undefined), ...col(e.value)];
    case "waterfall":
      return [...col(e.x, undefined), ...col(e.value)];
    case "kpi":
    case "gauge":
      return col(e.value);
  }
}

/** What each input holds when the page opens; undefined for inputs that follow the host page. */
function openingValues(params: BoardSpec["params"]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, p] of Object.entries(params ?? {})) {
    if ("bind" in p) continue;
    if (p.control === "text") out[name] = p.default ?? "";
    else if (p.control === "pick") out[name] = null;
    else out[name] = p.default;
  }
  return out;
}

/**
 * Conditions with each input replaced by its opening value: an empty
 * optional comparison drops out, as it does on the page. A comparison on an
 * input with no value stays, so the card is left out of the report.
 */
function atOpening(conds: readonly IRCondition[] | undefined, values: Record<string, unknown>): IRCondition[] | undefined {
  if (!conds) return conds;
  const ref = (v: unknown): { param: string; part?: "from" | "to"; optional?: boolean } | null =>
    v && typeof v === "object" && !Array.isArray(v) && "param" in v ? (v as never) : null;
  const value = (r: { param: string; part?: "from" | "to" }) => {
    if (!(r.param in values)) return undefined;
    const v = values[r.param];
    return r.part ? (v as Record<string, unknown> | null)?.[r.part] : v;
  };
  const walk = (c: IRCondition): IRCondition | null => {
    if (!isLeaf(c)) {
      const kids = ("any" in c ? c.any : c.all).map(walk).filter((x): x is IRCondition => x !== null);
      if (!kids.length) return null;
      return "any" in c ? { any: kids } : { all: kids };
    }
    const r = ref(c[2]);
    if (!r) {
      if (!Array.isArray(c[2])) return c;
      return [c[0], c[1], c[2].map((x) => (ref(x) && value(ref(x)!) != null ? value(ref(x)!) : x))] as never;
    }
    const v = value(r);
    if (v === undefined) return c;
    if (v === null || v === "") return r.optional ? null : c;
    return [c[0], c[1], v] as never;
  };
  return conds.map(walk).filter((x): x is IRCondition => x !== null);
}

function openedSpec(s: Spec, values: Record<string, unknown>): Spec {
  const ir = (q: IR): IR => {
    const where = atOpening(q.where, values);
    const having = atOpening(q.having, values);
    const out: IR = { ...q };
    if (where?.length) out.where = where;
    else delete out.where;
    if (having?.length) out.having = having;
    else delete out.having;
    return out;
  };
  return { ...s, data: ir(s.data), ...(s.combine ? { combine: s.combine.map((c) => ({ ...c, data: ir(c.data) })) } : {}) } as Spec;
}

export type PageReport = { automation: Automation; skipped: { title: string; why: string }[] };

/**
 * A saved page as a scheduled message: its first card is the automation's
 * own query and the others ride along as sections, each shown as a short
 * table. Cards that need someone on the page (inputs, calculators, a
 * clicked filter) or that the owner's role cannot read are left out and
 * listed in `skipped`. The result is validated like any automation.
 */
export function reportFromBoard(
  draft: Draft,
  m: ContractManifest,
  opts: { role: Role; schedule: Schedule; channel: string; title?: Record<string, string>; when?: "rows" | "always" },
): PageReport {
  const locale = m.defaultLocale;
  const body = draft.body;
  const cards: { title: Record<string, string>; spec: Spec }[] = [];
  const skipped: PageReport["skipped"] = [];
  const blocks = isBoard(body) ? (body as BoardSpec).blocks : [{ spec: body }];
  const values = openingValues(isBoard(body) ? (body as BoardSpec).params : (body as Spec).params);
  for (const b of blocks) {
    const spec = b.spec as Spec | { component: "metrics" | "series"; title?: Record<string, string> };
    const title = spec.title ?? {};
    if (spec.component === "metrics" || spec.component === "series") {
      skipped.push({ title: localize(title, locale, locale), why: "calculator cards are worked out on the page" });
      continue;
    }
    const s = openedSpec(spec as Spec, values);
    const q = checkQuery(s, "", m, { reads: draft.manifest.reads, role: opts.role, locale });
    if (q.params.length) skipped.push({ title: localize(title, locale, locale), why: "it follows inputs on the page" });
    else if (!q.ok) skipped.push({ title: localize(title, locale, locale), why: "it cannot run for you as it is" });
    else cards.push({ title: s.title, spec: s });
  }
  const extra = cards.slice(1 + MAX_SECTIONS);
  for (const c of extra) skipped.push({ title: localize(c.title, locale, locale), why: `a message carries at most ${1 + MAX_SECTIONS} parts` });
  const [lead, ...rest] = cards.slice(0, 1 + MAX_SECTIONS);
  const pipe = (s: Spec) => ({ data: s.data, ...(s.combine ? { combine: s.combine } : {}), ...(s.derive ? { derive: s.derive } : {}), ...(s.steps ? { steps: s.steps } : {}) });
  const reads = new Set<string>();
  for (const c of cards.slice(0, 1 + MAX_SECTIONS)) for (const t of checkQuery(c.spec, "", m, { reads: draft.manifest.reads, role: opts.role, locale }).touched) reads.add(t);
  const automation = {
    kind: "automation",
    title: opts.title ?? body.title,
    schedule: opts.schedule,
    ...(lead ? pipe(lead.spec) : { data: { scan: "", limit: 1 } }),
    when: opts.when ?? "always",
    repeat: "all",
    columns: lead ? shownColumns(lead.spec).slice(0, 8) : [],
    then: { notify: opts.channel },
    ...(rest.length ? { sections: rest.map((c) => ({ title: c.title, ...pipe(c.spec), columns: shownColumns(c.spec).slice(0, 8), rows: 20 })) } : {}),
    manifest: { reads: [...reads], acts: [], channels: [opts.channel] },
  } as Automation;
  return { automation, skipped };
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
    body: {
      component: "table",
      title: a.title,
      data: a.data,
      ...(a.combine ? { combine: a.combine } : {}),
      ...(a.derive ? { derive: a.derive } : {}),
      ...(a.steps ? { steps: a.steps } : {}),
      encode: { columns: a.columns },
    },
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
  // A threshold on totals ("only when overdue is above 10,000") is part of what it looks for.
  if (a.data.having?.length) lines.push(...d.lines.filter((l) => l.startsWith("Only ")));
  const changes: string[] = [];
  const steps = automationSteps(a);
  const notify = steps.find(isNotify);
  const intents = steps.filter((x): x is IntentStep => !isNotify(x));
  const each = a.repeat === "new" ? "new " : "";
  const labelOf = (name: string) => {
    const i = m.intents[name];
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
  if (a.sections?.length) {
    const titles = a.sections.map((x) => `“${localize(x.title, locale, m.defaultLocale)}”`);
    lines.push(
      `The message also shows ${titles.length === 1 ? titles[0] : `${titles.slice(0, -1).join(", ")} and ${titles[titles.length - 1]}`}, as they are on the day it is sent.`,
    );
    for (const x of a.sections) {
      const sd = describeDraft({ ...automationAsDraft({ ...a, ...x, columns: x.columns, sections: undefined } as Automation) }, m, { locale });
      lines.push(`${localize(x.title, locale, m.defaultLocale)}: ${sd.lines[0].charAt(0).toLowerCase()}${sd.lines[0].slice(1)}`);
    }
  }
  if (a.script) lines.push("Then runs its own code on the rows it found, on the server, to choose which to report; it can keep notes between runs and can call nothing.");
  if (a.repeat === "new") lines.push("A row is reported once, the first time it matches.");
  const cap = Math.min(MAX_REPORTED_ROWS, ...intents.map((x) => m.intents[x.intent]?.batch ?? 1));
  lines.push(`At most ${cap} ${cap === 1 ? "row" : "rows"} per run.`);
  const reads = [
    ...new Set([...d.reads, ...(a.sections ?? []).flatMap((x) => describeDraft(automationAsDraft({ ...a, ...x, sections: undefined } as Automation), m, { locale }).reads)]),
  ];
  return { title: localize(a.title, locale, m.defaultLocale), lines, reads, changes };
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
  /** What the automation's script kept for its next run (JSON, at most 64 KB). */
  memory?: unknown;
};

/** Most JSON an automation's script may keep between runs. */
export const MAX_SCRIPT_MEMORY = 65_536;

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
  /** The rest of the page, when the automation has sections: each a short table, in order. */
  sections?: { title: string; columns: { field: string; label: string; format?: string }[]; rows: Row[]; more: number }[];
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
  /** Rows of one resource for the owner, scoped and capped by the host, as for `serveQuery`. Give this or `query`. */
  load?: (resource: string) => Promise<Row[]>;
  /**
   * Runs the automation's validated query as the owner, in place of `load`,
   * for hosts whose data is in a database: `(ir, { today }) => runSql(ir, { ...db, manifest, today })`
   * with `runSql` from @bisquejs/sql. `today` is the owner's date in the contract's time zone.
   */
  query?: (ir: IR, opts: { today: string }) => Promise<QueryResult>;
  /** Delivers a message on one of the contract's channels, to the owner. */
  notify?: (message: AutomationMessage) => Promise<void>;
  /** Calls an intent as the owner, through the host's own write path. */
  act?: (intent: string, args: Record<string, unknown>) => Promise<{ ok: boolean; message?: string }>;
  /**
   * Runs an automation's script: `runScript` from @bisquejs/turbo. Without
   * it, an automation with a script fails with an error the owner sees.
   */
  script?: (source: string, input: { rows: Row[]; today: string; memory?: unknown }) => Promise<{ rows: unknown[]; memory?: unknown }>;
  /** Run even if not due (a "Run now" button). */
  force?: boolean;
  locale?: string;
};

export type RunOutcome = { ran: boolean; state: AutomationState; problems?: Problem[]; alert?: AutomationAlert };

const MAX_SEEN = 2000;

/**
 * Runs one automation if it is due, on the host's server. Re-validates it
 * against the contract and role as they are now; a rule that no longer
 * fits is marked broken and does nothing. Returns the state to store.
 */
export async function runAutomation(r: RunnableAutomation, opts: RunAutomationOptions): Promise<RunOutcome> {
  const out = await runOnce(r, opts);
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

/** The host's rows as an executor, so merges, computed columns and steps run as they do on a page. */
function hostExecutor(opts: RunAutomationOptions): Executor {
  return {
    run: (ir, ro) => queryRows(ir, ro.today ?? new Date().toISOString().slice(0, 10), opts),
    distinct: async () => [],
    version: () => 0,
  };
}

async function queryRows(ir: IR, today: string, opts: RunAutomationOptions): Promise<QueryResult> {
  if (opts.query) return opts.query(ir, { today });
  const load = opts.load;
  if (!load) throw new BisqueError("runAutomation needs load or query");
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
    { manifest: opts.manifest, today },
  );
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
  if (!opts.force && !isDue(a.schedule, { now, lastRunAt: state.lastRunAt, createdAt: r.createdAt, timeZone: tz })) return { ran: false, state };

  const done = (s: Partial<AutomationState>): RunOutcome => ({ ran: true, state: { ...state, ...s, lastRunAt: now.toISOString() } });
  try {
    const today = localParts(now, tz).date;
    const exec = hostExecutor(opts);
    const locale = opts.locale ?? m.defaultLocale;
    const ran = await runView(a, exec, { manifest: m, today, locale, params: {} });
    // Steps can drop or add rows after the query: count what the rule sees.
    let result = a.steps?.length ? { ...ran, total: ran.rows.length } : ran;
    let memory = state.memory;
    if (a.script) {
      if (!opts.script) throw new BisqueError("this host cannot run automation scripts");
      const out = await opts.script(a.script, { rows: ran.rows, today, ...(state.memory !== undefined ? { memory: state.memory } : {}) });
      const rows = scriptRows(out.rows, v.columns);
      if (out.memory !== undefined) {
        const json = JSON.stringify(out.memory);
        if (json === undefined || json.length > MAX_SCRIPT_MEMORY) throw new BisqueError(`the script kept more than ${MAX_SCRIPT_MEMORY / 1024} KB`);
        memory = JSON.parse(json);
      }
      result = { ...ran, rows, total: rows.length };
    }

    const keyOf = (row: Row) => (a.key ? String(row[a.key] ?? "") : canonicalJson(row));
    const seen = new Set(state.seen ?? []);
    const fresh = a.repeat === "new" ? result.rows.filter((row) => !seen.has(keyOf(row))) : result.rows;
    const report = fresh.slice(0, MAX_REPORTED_ROWS);
    const nextSeen = a.repeat === "new" ? [...(state.seen ?? []), ...report.map(keyOf)].slice(-MAX_SEEN) : state.seen;

    if (!report.length && a.when === "rows") return done({ lastStatus: "quiet", lastCount: 0, lastMessage: undefined, seen: nextSeen, memory });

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
      const sections = await Promise.all(
        (a.sections ?? []).map(async (sec) => {
          const res = await runView(sec, exec, { manifest: m, today, locale, params: {} });
          const cols = checkQuery(sec, "", m, { reads: a.manifest.reads, role: r.role, locale }).columns;
          const shown = res.rows.slice(0, sec.rows ?? 20);
          return {
            title: localize(sec.title, locale, m.defaultLocale),
            columns: sec.columns.map((c) => ({
              field: c.field,
              label: c.label ? localize(c.label, locale, m.defaultLocale) : columnLabel(cols[c.field], c.field),
              format: c.format,
            })),
            rows: shown,
            more: res.rows.length - shown.length,
          };
        }),
      );
      await opts.notify({
        channel: notify.notify,
        automationId: r.id,
        title: d.title,
        lines: d.lines,
        columns,
        rows,
        matched: result.total,
        more: fresh.length - rows.length,
        ...(sections.length ? { sections } : {}),
      });
    };

    if (!intents.length) {
      await sendTo(report);
      return done({ lastStatus: "sent", lastCount: report.length, lastMessage: undefined, seen: nextSeen, progress: undefined, memory });
    }

    if (!opts.act) throw new BisqueError("this host cannot run intents from automations");
    // The smallest batch of any step bounds how many rows one run takes on.
    const cap = Math.min(...intents.map((x) => m.intents[x.intent]?.batch ?? 1), MAX_REPORTED_ROWS);
    const batch = report.slice(0, cap);
    const progress: Record<string, number> = { ...state.progress };
    const failed: string[] = [];
    const finished: Row[] = [];
    for (const row of batch) {
      const k = keyOf(row);
      let step = progress[k] ?? 0;
      for (; step < intents.length; step++) {
        const res = await opts.act(intents[step].intent, evalArgs(intents[step].args, { row, today }));
        if (!res.ok) {
          failed.push(res.message ?? "failed");
          break;
        }
      }
      if (step < intents.length) progress[k] = step;
      else {
        delete progress[k];
        finished.push(row);
      }
    }
    // Only rows that went through every step count as seen: a failed row resumes at its failed step next run.
    const finishedKeys = finished.map(keyOf);
    const seenAfter = a.repeat === "new" ? [...(state.seen ?? []), ...finishedKeys].slice(-MAX_SEEN) : state.seen;
    // Rows that left the query (closed by hand, say) need no resuming.
    const live = new Set(result.rows.map(keyOf));
    for (const k of Object.keys(progress)) if (!live.has(k)) delete progress[k];
    if (notify && (finished.length || a.when === "always")) await sendTo(finished);
    return done({
      lastStatus: failed.length ? "error" : notify && (finished.length || a.when === "always") ? "sent" : "acted",
      lastCount: finished.length,
      lastMessage: failed.length ? `${failed.length} of ${batch.length} failed: ${failed[0]}`.slice(0, 500) : undefined,
      seen: seenAfter,
      progress: Object.keys(progress).length ? progress : undefined,
      memory,
    });
  } catch (e) {
    const problems = e instanceof BisqueError ? e.problems : [];
    return { ran: true, state: { ...state, lastRunAt: now.toISOString(), lastStatus: "error", lastMessage: (e instanceof Error ? e.message : String(e)).slice(0, 500) }, problems };
  }
}

/**
 * What the host keeps of a script's rows: plain objects, only the query's
 * own columns, only plain values. A script can choose and reorder rows and
 * recompute a column's value; it cannot add a column the card did not have.
 */
function scriptRows(rows: unknown[], columns: Record<string, Column>): Row[] {
  const out: Row[] = [];
  for (const r of rows.slice(0, 5000)) {
    if (!r || typeof r !== "object" || Array.isArray(r)) continue;
    const row: Row = {};
    for (const k of Object.keys(columns)) {
      const v = (r as Record<string, unknown>)[k];
      if (v === null || typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) row[k] = v as Row[string];
    }
    out.push(row);
  }
  return out;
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
  "combine"?, "derive"?, "steps"?, // as on a view, so a rule can watch a computed number (net income below zero, a forecast)
  "when": "rows" | "always",       // rows: only when there is something to report; always: a digest every time (notify only)
  "repeat": "new" | "all",         // new: report each row once, the first time it matches; all: every matching row every time
  "key": "<output column that identifies a row, e.g. id>",   // required for repeat "new"
  "columns": [{ "field": col, "label"?: {..}, "format"?: "number"|"money"|"percent"|"date"|"month"|"text" }],   // what the message shows, 1-8
  "then": <step> | [<step>, ...],  // one step, or a workflow of up to 4: intents run in order per row, then at most one notify, last
      // <step>: { "notify": "<channel>" } | { "intent": "<automatable intent>", "args": { "<arg>": <argExpr without input/param> } }
  "script"?: "<JavaScript, ≤8,000 chars; only when the context's features include automationScripts>",   // function run(rows, { today, memory }) { return rows | { rows, memory } }: picks rows to report after the query, on the server; memory is what it returned last run (≤64 KB JSON). No other API; it calls nothing.
  "sections"?: [{ "title": {..}, "data": <query>, "combine"?, "derive"?, "steps"?, "columns": [...], "rows"?: 1-50 }],   // up to 7 more parts of a page in the same message; needs a notify step
  "manifest": { "reads": [resources every query touches], "acts": [the intents the steps call, in order, no repeats], "channels": [the notify step's channel, if any] }
}
"Email me this page every Monday": when "always", repeat "all", the page's first card as data and columns, the other cards as sections (as the page opens: leave out comparisons on empty optional inputs, use input defaults elsewhere).
Notifications always go to the user who owns the automation; never ask for or write an address.
"for more than N days" on a date field is ["<field>", "<", { "today": -N }]. Prefer repeat "new" with key "id" for alerts, so the user is told once per row.
"Do X, then email me" is a workflow: [{ "intent": "x", ... }, { "notify": "email" }]; the message lists the rows every intent step succeeded for.`;

/** Equality of two automations as saved data (for "no change" checks). */
export function sameAutomation(a: Automation, b: Automation): boolean {
  return canonicalJson(a) === canonicalJson(b);
}
