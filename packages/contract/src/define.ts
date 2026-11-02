import { z } from "zod";
import { BisqueError, problem, type LocalizedText, type Problem, type Role } from "@bisque/core";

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
  /** Reserved for automations (decision D3). Rejected in v1. */
  schedule?: never;
  channel?: never;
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
export type ExtensionPointInput = { row: string; returns: string };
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
  /** Deferred after v1 (Appendix C); accepted, published, and ignored by the validator. */
  extensionPoints?: Record<string, ExtensionPointInput>;
  /**
   * Typed tokens users may change by asking ("use our company colours").
   * Values only, never CSS text; the host turns them into styles (P6).
   */
  theme?: Record<string, ThemeTokenInput>;
  /** Per-role permissions. Omit to give every role every read and intent. */
  roles?: Record<Role, RoleInput>;
};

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
      out.push(problem(`intents.${name}`, "deferred", "schedule and channel are reserved for automations, which v1 does not support"));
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
    if (Array.isArray(arr)) for (const x of arr) {
      const v = findMeta(x, key);
      if (v !== undefined) return v;
    }
  }
  return undefined;
}

export { findMeta };
