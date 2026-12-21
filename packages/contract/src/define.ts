import { z } from "zod";
import { featureProblems, type Feature, type Tier } from "./features";
import { BisqueError, problem, type LocalizedText, type Problem, type Role } from "@bisquejs/core";

export { z };

export const REF_META = "x-bisque-ref";

/**
 * A declared foreign key. Joins in the query algebra may follow only these
 * edges (Proposition 1), and references are many-to-one by construction.
 */
export function ref(target: string, opts: { describe?: string; label?: string } = {}) {
  let s = z.string().meta({ [REF_META]: target, ...(opts.label ? { label: opts.label } : {}) });
  if (opts.describe) s = s.describe(opts.describe);
  return s;
}

export type Policy = "silent" | "toast-undo" | "confirm";
export type SlotKind = "spec" | "code" | "page";
export type ThemeTokenType = "color" | "length" | readonly string[];
/** A theme token with words for the proposal card and the model ("Brand colour"). */
export type ThemeTokenInput = ThemeTokenType | { type: ThemeTokenType; label?: string; describe?: string };

export type ResourceInput = {
  describe?: string;
  label?: string;
  fields: Record<string, z.ZodType>;
  /** Row cap κ_r. Queries must carry a limit no larger than this. */
  cap?: number;
  /**
   * Lookup values the model may see (P1 exception a, issue I2). `"share"`
   * shares every plain string field except ids and refs; a record names the
   * fields. Off by default, and listed on the review sheet.
   */
  values?: "share" | Record<string, "share">;
  /** Roles allowed to read. Omit for every role. */
  read?: Role[];
  /** Primary key. Defaults to `id` when the resource has one. */
  key?: string;
};

export type DerivedResourceInput = ResourceInput & { derived: true };

/**
 * A host function exposed as a read-only resource (issue I3). The function
 * itself is bound at runtime in the executor and never leaves the bundle;
 * only this declaration is published.
 */
export function derived(r: ResourceInput): DerivedResourceInput {
  return { ...r, derived: true };
}

export type ArgFieldDisplay = { label?: string; format?: "money" | "percent" | "date" | "list" | "text" };

export type IntentInput = {
  args: z.ZodObject;
  policy: Policy;
  describe?: string;
  label?: string | LocalizedText;
  rate?: { perMinute: number };
  /** Largest batch one confirm may cover (issue I12). Defaults to 1. */
  batch?: number;
  roles?: Role[];
  /** Marks deletions and other hard-to-reverse writes. `bisque check` requires `confirm` for these. */
  destructive?: boolean;
  /** Writes money or prices. `bisque review` requires `confirm` for these too. */
  money?: boolean;
  /** Display-only labels and formats for the host confirm (approval-card UX). */
  fields?: Record<string, ArgFieldDisplay>;
  /**
   * Lets an automation run this intent on its own, without a person
   * clicking (see `automations`). Off by default. Refused for `confirm`,
   * `destructive` and `money` intents: those always need a person.
   */
  automate?: boolean;
  /** Not intent options: schedules and channels belong to `automations`. */
  schedule?: never;
  channel?: never;
};

/** Where an automation can deliver. The host delivers only to the automation's owner. */
export type ChannelInput = { label?: string; describe?: string };

/**
 * Automations: saved rules that run on the host's server on a schedule
 * ("every morning, email me critical cards open for more than a week").
 * Off unless declared. The host runs them (`runAutomation`), loads rows
 * itself and delivers through its own channels, so records still never
 * reach the model.
 */
export type AutomationsInput = {
  /**
   * How often the host's scheduler runs automations. With `"day"`, users
   * can pick days but not hours; with `"hour"`, they can pick both.
   */
  cadence: "hour" | "day";
  /** Delivery channels, such as `email`. Always to the automation's owner, never to an address the user or model types. */
  channels: Record<string, ChannelInput>;
  /** Roles allowed to create automations. Omit for every role. */
  roles?: Role[];
  /** Most automations one user may keep. Defaults to 20. */
  maxPerUser?: number;
  /** IANA time zone the schedule is read in, e.g. Europe/Bucharest. Defaults to UTC. */
  timeZone?: string;
};

export type NavigationInput = { args: z.ZodObject; describe?: string; label?: string };

export type ContextInput = {
  type: z.ZodType;
  pages?: string[];
  when?: string;
  describe?: string;
  /** What an artifact bound to this context follows, as a noun phrase: "the month tab". */
  label?: string;
};

export type SlotInput = {
  accepts: SlotKind[];
  size?: "wide" | "narrow";
  context?: string[];
  /** Where the slot is, in words, for proposal cards ("below the month table"). */
  label?: string;
  /** Starter prompts shown in the empty slot (issue I7). */
  starters?: string[];
};

export type ComponentInput = { props: z.ZodObject; describe?: string };
/**
 * A place on one of the host's own screens that a code artifact (Bisque
 * Turbo) can fill per row: an extra column, a row colour, a badge. The host
 * passes the rows it already shows; the code returns one value per row,
 * which the host checks against `returns` and draws itself.
 */
export type ExtensionPointInput = {
  /** The row type's name, as the host calls it (e.g. `MonthRow`). */
  row: string;
  /** What each value may be: `number`, `string`, `boolean`, or listed words, joined by `|`, after an optional `name:` (`tone: ok | warn | bad`). */
  returns: string;
  /** Where it is, in words ("an extra column in the month table"). */
  label?: string;
  /** The row's fields and their types, so the model knows what it gets (`{ month: "string", value: "number" }`). */
  fields?: Record<string, string>;
};

/**
 * A screen of the host whose sections users may reorder, hide or rename
 * through a code artifact ("put run-outs first, hide the brand filter").
 * The code returns an arrangement; the host checks it and lays out its own
 * sections. Required sections cannot be hidden.
 */
export type LayoutInput = {
  label?: string;
  sections: Record<string, { label: string; required?: boolean }>;
};
export type RoleInput = { reads?: "*" | string[]; intents?: "*" | string[]; workspace?: boolean };

export type ContractInput = {
  app: string;
  /** Semver. Bump on every change to the declarative part. */
  version?: string;
  locales?: string[];
  defaultLocale?: string;
  glossary?: Record<string, string>;
  resources: Record<string, ResourceInput | DerivedResourceInput>;
  intents?: Record<string, IntentInput>;
  navigation?: Record<string, NavigationInput>;
  context?: Record<string, ContextInput>;
  slots?: Record<string, SlotInput>;
  components?: Record<string, ComponentInput>;
  /** Places on the host's own screens that code artifacts can fill per row (Bisque Turbo hooks). */
  extensionPoints?: Record<string, ExtensionPointInput>;
  /** Screens whose sections code artifacts may rearrange. */
  layouts?: Record<string, LayoutInput>;
  /**
   * Typed tokens users may change by asking ("use our company colours").
   * Values only, never CSS text; the host turns them into styles (P6).
   */
  theme?: Record<string, ThemeTokenInput>;
  /** Per-role permissions. Omit to give every role every read and intent. */
  roles?: Record<Role, RoleInput>;
  /** Scheduled rules users can create by asking. Absent: automations are off. */
  automations?: AutomationsInput;
  /**
   * Whether users may take what a view shows out of the app: `csv` is a
   * download of the rows on screen, `print` a print button. Both are on for
   * every role by default; set either to `false` to turn it off, or list
   * `roles` to limit both to some roles.
   */
  exports?: ExportsInput;
  /**
   * Bisque Turbo: views and tools written as code, not only as specs. On for
   * every user, in every slot that takes views; a user turns it on for a chat
   * by typing `/turbo` in the composer. The code runs in Bisque's interpreter
   * in the browser, with no network, storage, cookies or page access; it
   * reads through the same checked queries and writes through the same
   * declared intents and host confirm as a spec. What it draws is up to it,
   * so a turbo artifact can show something wrong; it cannot reach anything a
   * spec could not. `false` turns it off for the whole app, for hosts whose
   * Content Security Policy cannot allow WebAssembly.
   */
  turbo?: false;
  /**
   * Per app, which code features are in the main product, behind `/turbo`,
   * or off, over Bisque's own choice (`FEATURE_TIERS`): `{ memory: "main",
   * addons: "off" }`. A feature is never more available than the one it
   * depends on (add-ons need code, hooks need add-ons).
   */
  features?: Partial<Record<Feature, Tier>>;
};

export type ExportsInput = { csv?: boolean; print?: boolean; roles?: "*" | Role[] };

/** The whole contract H as the host's bundle holds it: schemas included, no functions. */
export type Contract = Required<Pick<ContractInput, "app" | "version" | "locales" | "defaultLocale" | "glossary">> &
  Omit<ContractInput, "app" | "version" | "locales" | "defaultLocale" | "glossary"> & {
    intents: Record<string, IntentInput>;
    navigation: Record<string, NavigationInput>;
    context: Record<string, ContextInput>;
    slots: Record<string, SlotInput>;
    components: Record<string, ComponentInput>;
    theme: Record<string, ThemeTokenInput>;
  };

const SEMVER = /^\d+\.\d+\.\d+(-[\w.]+)?$/;
const NAME = /^[a-z][a-z0-9_]*$/;
const DOTTED = /^[a-z0-9][\w-]*(\.[\w-]+)*$/i;

export function defineBisque(input: ContractInput): Contract {
  const c: Contract = {
    version: "0.1.0",
    locales: ["en"],
    glossary: {},
    intents: {},
    navigation: {},
    context: {},
    slots: {},
    components: {},
    theme: {},
    ...input,
    defaultLocale: input.defaultLocale ?? input.locales?.[0] ?? "en",
  };
  const problems = checkContract(c);
  if (problems.length) throw new BisqueError("Invalid Bisque contract", problems);
  return c;
}

function checkContract(c: Contract): Problem[] {
  const out: Problem[] = [];
  if (!c.app) out.push(problem("app", "schema", "app is required"));
  if (!SEMVER.test(c.version)) out.push(problem("version", "schema", "version must be semver, e.g. 1.3.0"));
  if (!c.locales.includes(c.defaultLocale)) out.push(problem("defaultLocale", "locale", "defaultLocale must be one of locales"));
  for (const [name, r] of Object.entries(c.resources)) {
    if (!NAME.test(name)) out.push(problem(`resources.${name}`, "schema", "resource names are lower_snake_case"));
    for (const [f, schema] of Object.entries(r.fields)) {
      if (!NAME.test(f)) out.push(problem(`resources.${name}.fields.${f}`, "schema", "field names are lower_snake_case"));
      const target = refTarget(schema);
      if (target && !c.resources[target]) out.push(problem(`resources.${name}.fields.${f}`, "unknown_resource", `ref("${target}") points to an undeclared resource`));
    }
    if (r.cap !== undefined && (!Number.isInteger(r.cap) || r.cap < 1)) out.push(problem(`resources.${name}.cap`, "limit", "cap must be a positive integer"));
    if (r.values && r.values !== "share") {
      for (const f of Object.keys(r.values)) if (!r.fields[f]) out.push(problem(`resources.${name}.values.${f}`, "unknown_field", "shared field is not declared"));
    }
    if (r.key && !r.fields[r.key]) out.push(problem(`resources.${name}.key`, "unknown_field", "key is not a declared field"));
  }
  for (const [name, i] of Object.entries(c.intents)) {
    if (!DOTTED.test(name)) out.push(problem(`intents.${name}`, "schema", "intent names look like note.add"));
    if (!(i.args instanceof z.ZodObject)) out.push(problem(`intents.${name}.args`, "schema", "args must be a z.object"));
    if (!["silent", "toast-undo", "confirm"].includes(i.policy)) out.push(problem(`intents.${name}.policy`, "schema", "policy is silent, toast-undo or confirm"));
    if ((i as { schedule?: unknown }).schedule !== undefined || (i as { channel?: unknown }).channel !== undefined)
      out.push(problem(`intents.${name}`, "deferred", "schedules and channels are declared once, under automations, not per intent"));
    if (i.automate && (i.policy === "confirm" || i.destructive || i.money))
      out.push(problem(`intents.${name}.automate`, "schema", "an intent that needs confirm, or is destructive or writes money, cannot run unattended"));
  }
  if (c.automations) {
    const a = c.automations;
    if (a.cadence !== "hour" && a.cadence !== "day") out.push(problem("automations.cadence", "schema", 'cadence is "hour" or "day"'));
    const channels = Object.keys(a.channels ?? {});
    for (const ch of channels) if (!NAME.test(ch)) out.push(problem(`automations.channels.${ch}`, "schema", "channel names are lower_snake_case, e.g. email"));
    const automatable = Object.values(c.intents).some((i) => i.automate);
    if (!channels.length && !automatable) out.push(problem("automations.channels", "schema", "declare at least one channel, or an intent with automate: true"));
    if (a.maxPerUser !== undefined && (!Number.isInteger(a.maxPerUser) || a.maxPerUser < 1))
      out.push(problem("automations.maxPerUser", "limit", "maxPerUser must be a positive integer"));
    if (a.timeZone !== undefined && !validTimeZone(a.timeZone)) out.push(problem("automations.timeZone", "schema", `"${a.timeZone}" is not an IANA time zone`));
  } else {
    for (const [name, i] of Object.entries(c.intents))
      if (i.automate) out.push(problem(`intents.${name}.automate`, "schema", "automate needs an automations block in the contract"));
  }
  for (const [name, n] of Object.entries(c.navigation)) {
    if (!DOTTED.test(name)) out.push(problem(`navigation.${name}`, "schema", "navigation names look like open.product"));
    if (c.intents[name]) out.push(problem(`navigation.${name}`, "schema", "a name cannot be both an intent and a navigation"));
    if (!(n.args instanceof z.ZodObject)) out.push(problem(`navigation.${name}.args`, "schema", "args must be a z.object"));
  }
  for (const [id, s] of Object.entries(c.slots)) {
    for (const k of s.context ?? []) if (!c.context[k]) out.push(problem(`slots.${id}.context`, "context", `context "${k}" is not declared`));
    if (!s.accepts?.length) out.push(problem(`slots.${id}.accepts`, "schema", "a slot accepts at least one kind"));
  }
  for (const [id, p] of Object.entries(c.extensionPoints ?? {})) {
    const words = p.returns
      .replace(/^\s*[A-Za-z_][\w-]*\s*:/, "")
      .split("|")
      .map((w) => w.trim());
    if (!words.filter(Boolean).length || !words.every((w) => /^[A-Za-z0-9_-]{1,32}$/.test(w)))
      out.push(problem(`extensionPoints.${id}.returns`, "schema", 'returns is types or words joined by "|", e.g. "number | string" or "tone: ok | warn | bad"'));
  }
  for (const m of featureProblems(c.features)) out.push(problem("features", "schema", m));
  for (const [id, l] of Object.entries(c.layouts ?? {})) {
    const sections = Object.entries(l.sections ?? {});
    if (sections.length < 2) out.push(problem(`layouts.${id}.sections`, "schema", "a layout has at least two sections"));
    for (const [s, d] of sections)
      if (!/^[a-zA-Z][\w-]{0,40}$/.test(s) || !d?.label) out.push(problem(`layouts.${id}.sections.${s}`, "schema", "a section has a simple id and a label"));
  }
  for (const [name, t] of Object.entries(c.theme)) {
    if (!/^[a-z][a-zA-Z0-9]*$/.test(name)) out.push(problem(`theme.${name}`, "schema", "theme token names are camelCase words, e.g. brand"));
    const type = themeTokenType(t);
    const ok = type === "color" || type === "length" || (Array.isArray(type) && type.length > 0 && type.every((v) => typeof v === "string" && /^[a-z0-9-]{1,32}$/.test(v)));
    if (!ok) out.push(problem(`theme.${name}`, "schema", 'a theme token is "color", "length" or a list of lower-case options'));
  }
  for (const [role, r] of Object.entries(c.roles ?? {})) {
    if (Array.isArray(r.reads)) for (const res of r.reads) if (!c.resources[res]) out.push(problem(`roles.${role}.reads`, "unknown_resource", `"${res}" is not a resource`));
    if (Array.isArray(r.intents)) for (const it of r.intents) if (!c.intents[it]) out.push(problem(`roles.${role}.intents`, "unknown_intent", `"${it}" is not an intent`));
  }
  return out;
}

function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The value type of a theme token, whichever way it was declared. */
export function themeTokenType(t: ThemeTokenInput): ThemeTokenType {
  return typeof t === "object" && !Array.isArray(t) ? (t as { type: ThemeTokenType }).type : (t as ThemeTokenType);
}

/** The resource a field references, if it was declared with ref(). */
export function refTarget(schema: z.ZodType): string | undefined {
  return findMeta(z.toJSONSchema(schema, { unrepresentable: "any" }), REF_META) as string | undefined;
}

function findMeta(js: unknown, key: string): unknown {
  if (!js || typeof js !== "object") return undefined;
  const o = js as Record<string, unknown>;
  if (key in o) return o[key];
  for (const k of ["anyOf", "oneOf", "allOf"]) {
    const arr = o[k];
    if (Array.isArray(arr))
      for (const x of arr) {
        const v = findMeta(x, key);
        if (v !== undefined) return v;
      }
  }
  return undefined;
}

export { findMeta };
