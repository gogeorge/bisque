import { z } from "zod";
import { canonicalJson, sha256Hex, type LocalizedText, type Role } from "@bisquejs/core";
import { resolveFeatures, type FeatureTiers } from "./features";
import { findMeta, REF_META, themeTokenType, type Contract, type Policy, type SlotKind, type ThemeTokenType, type ArgFieldDisplay, type RoleInput } from "./define";

/**
 * The declarative part of H: what `bisque push` publishes and the conductor
 * and validator read. Plain JSON. No functions, no rows, no tenant field.
 */
export type ContractManifest = {
  format: 1;
  app: string;
  version: string;
  locales: string[];
  defaultLocale: string;
  glossary: Record<string, string>;
  resources: Record<string, ResourceManifest>;
  intents: Record<string, IntentManifest>;
  navigation: Record<string, NavigationManifest>;
  context: Record<string, ContextManifest>;
  slots: Record<string, SlotManifest>;
  components: Record<string, { describe?: string; props: JsonSchema }>;
  extensionPoints: Record<string, { row: string; returns: string; label?: string; fields?: Record<string, string> }>;
  /** Present only when the host declares layouts, so older hashes hold. */
  layouts?: Record<string, { label?: string; sections: Record<string, { label: string; required?: boolean }> }>;
  theme: Record<string, ThemeTokenType>;
  /** Labels and descriptions for theme tokens, when the host gave any. Absent otherwise, so older hashes hold. */
  themeMeta?: Record<string, { label?: string; describe?: string }>;
  roles?: Record<Role, RoleInput>;
  /** Present only when the host declares automations, so older hashes hold. */
  automations?: AutomationsManifest;
  /** Present only when the host narrows exports (they are on for every role by default), so older hashes hold. */
  exports?: { csv: boolean; print: boolean; roles: "*" | Role[] };
  /** Present only when the host turns code artifacts (Bisque Turbo) off, so older hashes hold. */
  turbo?: false;
  /** Present only when the host overrides Bisque's feature tiers, so older hashes hold. */
  features?: Partial<FeatureTiers>;
};

export type AutomationsManifest = {
  cadence: "hour" | "day";
  channels: Record<string, { label?: string; describe?: string }>;
  roles: "*" | Role[];
  maxPerUser: number;
  timeZone: string;
};

export type JsonSchema = Record<string, unknown>;

export type FieldType = "string" | "number" | "boolean" | "date" | "datetime" | "enum" | "array" | "object" | "unknown";

export type FieldDescriptor = {
  type: FieldType;
  nullable: boolean;
  enum?: string[];
  describe?: string;
  label?: string;
  unit?: string;
  ref?: string;
  /** Previous name, for automatic artifact migration on rename (issue I13). */
  renamedFrom?: string;
};

export type ResourceManifest = {
  describe?: string;
  label?: string;
  derived: boolean;
  cap?: number;
  key?: string;
  read: "*" | Role[];
  /** Fields whose values the host shares with the model (I2). */
  share: string[];
  fields: Record<string, FieldDescriptor>;
};

export type IntentManifest = {
  describe?: string;
  label?: string | LocalizedText;
  policy: Policy;
  rate?: { perMinute: number };
  batch: number;
  roles: "*" | Role[];
  destructive: boolean;
  money: boolean;
  args: JsonSchema;
  fields?: Record<string, ArgFieldDisplay>;
  /** May run unattended from an automation. Absent when false, so older hashes hold. */
  automate?: true;
};

export type NavigationManifest = { describe?: string; label?: string; args: JsonSchema };
export type ContextManifest = { type: FieldDescriptor; pages: string[]; when?: string; describe?: string; label?: string };
export type SlotManifest = { accepts: SlotKind[]; size: "wide" | "narrow"; context: string[]; label?: string; starters: string[] };

function jsonSchema(s: z.ZodType): JsonSchema {
  const js = z.toJSONSchema(s, { unrepresentable: "any" }) as JsonSchema;
  delete js.$schema;
  return js;
}

export function describeField(schema: z.ZodType): FieldDescriptor {
  const js = jsonSchema(schema);
  let node: Record<string, unknown> = js;
  let nullable = false;
  const variants = (js.anyOf ?? js.oneOf) as Record<string, unknown>[] | undefined;
  if (variants) {
    const nonNull = variants.filter((v) => v.type !== "null");
    nullable = nonNull.length < variants.length;
    node = { ...nonNull[0], ...Object.fromEntries(Object.entries(js).filter(([k]) => k !== "anyOf" && k !== "oneOf")) };
  }
  let t = node.type;
  if (Array.isArray(t)) {
    nullable = nullable || t.includes("null");
    t = t.find((x) => x !== "null");
  }
  let type: FieldType = "unknown";
  if (Array.isArray(node.enum)) type = "enum";
  else if (t === "string") type = node.format === "date" ? "date" : node.format === "date-time" ? "datetime" : "string";
  else if (t === "number" || t === "integer") type = "number";
  else if (t === "boolean") type = "boolean";
  else if (t === "array") type = "array";
  else if (t === "object") type = "object";
  const meta = (k: string) => (findMeta(js, k) as string | undefined) ?? (node[k] as string | undefined);
  const d: FieldDescriptor = { type, nullable };
  if (type === "enum") d.enum = (node.enum as unknown[]).map(String);
  const describe = (js.description as string | undefined) ?? (node.description as string | undefined);
  if (describe) d.describe = describe;
  for (const k of ["label", "unit", "renamedFrom"] as const) {
    const v = meta(k);
    if (v) d[k] = v;
  }
  const r = meta(REF_META);
  if (r) d.ref = r;
  return d;
}

export function toManifest(c: Contract): ContractManifest {
  const resources: Record<string, ResourceManifest> = {};
  for (const [name, r] of Object.entries(c.resources)) {
    const fields = Object.fromEntries(Object.entries(r.fields).map(([f, s]) => [f, describeField(s)]));
    const key = r.key ?? ("id" in fields ? "id" : undefined);
    let share: string[] = [];
    if (r.values === "share")
      share = Object.entries(fields)
        .filter(([f, d]) => d.type === "string" && !d.ref && f !== key && f !== "id")
        .map(([f]) => f);
    else if (r.values) share = Object.keys(r.values).filter((f) => r.values && (r.values as Record<string, string>)[f] === "share");
    resources[name] = {
      describe: r.describe,
      label: r.label,
      derived: "derived" in r && r.derived === true,
      cap: r.cap,
      key,
      read: r.read ?? "*",
      share,
      fields,
    };
  }
  const intents = Object.fromEntries(
    Object.entries(c.intents).map(([n, i]) => [
      n,
      {
        describe: i.describe,
        label: i.label,
        policy: i.policy,
        rate: i.rate,
        batch: i.batch ?? 1,
        roles: i.roles ?? "*",
        destructive: !!i.destructive,
        money: !!i.money,
        args: jsonSchema(i.args),
        fields: i.fields,
        ...(i.automate ? { automate: true as const } : {}),
      } satisfies IntentManifest,
    ]),
  );
  const navigation = Object.fromEntries(Object.entries(c.navigation).map(([n, v]) => [n, { describe: v.describe, label: v.label, args: jsonSchema(v.args) }]));
  const context = Object.fromEntries(
    Object.entries(c.context).map(([n, v]) => [
      n,
      { type: describeField(v.type), pages: v.pages ?? [], when: v.when, describe: v.describe ?? describeField(v.type).describe, label: v.label },
    ]),
  );
  const slots = Object.fromEntries(
    Object.entries(c.slots).map(([id, s]) => [id, { accepts: s.accepts, size: s.size ?? "wide", context: s.context ?? [], label: s.label, starters: s.starters ?? [] }]),
  );
  const components = Object.fromEntries(Object.entries(c.components).map(([n, v]) => [n, { describe: v.describe, props: jsonSchema(v.props) }]));
  const theme = Object.fromEntries(Object.entries(c.theme).map(([n, t]) => [n, themeTokenType(t)]));
  const themeMeta = Object.fromEntries(
    Object.entries(c.theme)
      .filter(([, t]) => typeof t === "object" && !Array.isArray(t) && ((t as { label?: string }).label || (t as { describe?: string }).describe))
      .map(([n, t]) => [n, { label: (t as { label?: string }).label, describe: (t as { describe?: string }).describe }]),
  );
  return strip({
    format: 1,
    app: c.app,
    version: c.version,
    locales: c.locales,
    defaultLocale: c.defaultLocale,
    glossary: c.glossary,
    resources,
    intents,
    navigation,
    context,
    slots,
    components,
    extensionPoints: c.extensionPoints ?? {},
    ...(c.layouts && Object.keys(c.layouts).length ? { layouts: c.layouts } : {}),
    theme,
    ...(Object.keys(themeMeta).length ? { themeMeta } : {}),
    roles: c.roles,
    ...(c.automations
      ? {
          automations: {
            cadence: c.automations.cadence,
            channels: Object.fromEntries(Object.entries(c.automations.channels ?? {}).map(([n, ch]) => [n, { label: ch.label, describe: ch.describe }])),
            roles: c.automations.roles ?? "*",
            maxPerUser: c.automations.maxPerUser ?? 20,
            timeZone: c.automations.timeZone ?? "UTC",
          } satisfies AutomationsManifest,
        }
      : {}),
    // Exports are on for everyone unless the contract says otherwise; only a contract that narrows them carries the block, so older hashes hold.
    ...(c.exports && (c.exports.csv === false || c.exports.print === false || (c.exports.roles && c.exports.roles !== "*"))
      ? { exports: { csv: c.exports.csv !== false, print: c.exports.print !== false, roles: c.exports.roles ?? "*" } }
      : {}),
    ...(c.turbo === false ? { turbo: false as const } : {}),
    ...(c.features && Object.keys(c.features).length ? { features: Object.fromEntries(Object.entries(c.features).sort(([a], [b]) => a.localeCompare(b))) } : {}),
  });
}

/** Drop undefined values so the manifest round-trips through JSON unchanged. */
function strip<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

export function contractHash(m: ContractManifest): Promise<string> {
  return sha256Hex(canonicalJson(m));
}

// ── Permissions ──────────────────────────────────────────────────────────────

const DEFAULT_ADMINS = ["owner", "admin"];

export function canRead(m: ContractManifest, role: Role, resource: string): boolean {
  const r = m.resources[resource];
  if (!r) return false;
  if (r.read !== "*" && !r.read.includes(role)) return false;
  const rr = m.roles?.[role];
  if (m.roles && !rr) return false;
  if (rr?.reads && rr.reads !== "*" && !rr.reads.includes(resource)) return false;
  return true;
}

export function canAct(m: ContractManifest, role: Role, intent: string): boolean {
  const i = m.intents[intent];
  if (!i) return false;
  if (i.roles !== "*" && !i.roles.includes(role)) return false;
  const rr = m.roles?.[role];
  if (m.roles && !rr) return false;
  if (rr?.intents && rr.intents !== "*" && !rr.intents.includes(intent)) return false;
  return true;
}

/** Whether a slot can hold a code artifact: any slot that takes views or pages, or that names `"code"`. */
export function slotTakesCode(s: SlotManifest): boolean {
  return s.accepts.includes("code") || s.accepts.includes("spec") || s.accepts.includes("page");
}

/**
 * Whether this app takes code artifacts at all: the `code` feature is not
 * off (see `resolveFeatures`). Whether a chat needs `/turbo` for them is the
 * feature's tier. Code reads and writes only what its user's role allows,
 * so no role needs a permission of its own.
 */
export function canTurbo(m: ContractManifest): boolean {
  return resolveFeatures(m).code !== "off";
}

/** Whether a role may take a view's rows out of the app as a CSV file, or print it. On for every role unless the contract turns it off or names roles. */
export function canExport(m: ContractManifest, role: Role, kind: "csv" | "print"): boolean {
  const e = m.exports;
  if (!e) return true;
  if (!e[kind]) return false;
  return e.roles === "*" || e.roles.includes(role);
}

/** Whether a role may create automations at all. */
export function canAutomate(m: ContractManifest, role: Role): boolean {
  const a = m.automations;
  return !!a && (a.roles === "*" || a.roles.includes(role));
}

/** Whether an automation may run this intent unattended for this role. */
export function canAutomateIntent(m: ContractManifest, role: Role, intent: string): boolean {
  const i = m.intents[intent];
  return !!i?.automate && i.policy !== "confirm" && !i.destructive && !i.money && canAct(m, role, intent);
}

export function channelLabel(m: ContractManifest, channel: string): string {
  return m.automations?.channels[channel]?.label ?? channel.replace(/_/g, " ");
}

/** Whether a role may make workspace-wide changes (share artifacts with edit rights, theme, labels). */
export function canWorkspace(m: ContractManifest, role: Role): boolean {
  return m.roles?.[role]?.workspace ?? DEFAULT_ADMINS.includes(role);
}

export function readableResources(m: ContractManifest, role: Role): string[] {
  return Object.keys(m.resources).filter((r) => canRead(m, role, r));
}

export function fieldLabel(m: ContractManifest, resource: string, field: string): string {
  const d = m.resources[resource]?.fields[field];
  return d?.label ?? field.replace(/_/g, " ");
}

export function themeLabel(m: ContractManifest, token: string): string {
  return m.themeMeta?.[token]?.label ?? token.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
}

export function resourceLabel(m: ContractManifest, resource: string): string {
  return m.resources[resource]?.label ?? resource.replace(/_/g, " ");
}

// ── Bisque Turbo: hooks and layouts ─────────────────────────────────────────

/** How an extension point's `returns` reads: the types and words a value may be. */
export function parseReturns(returns: string): { types: Set<"number" | "string" | "boolean">; words: Set<string> } {
  const body = /^\s*[A-Za-z_][\w-]*\s*:(?!\/)/.test(returns) ? returns.slice(returns.indexOf(":") + 1) : returns;
  const types = new Set<"number" | "string" | "boolean">();
  const words = new Set<string>();
  for (const part of body
    .split("|")
    .map((p) => p.trim())
    .filter(Boolean)) {
    if (part === "number" || part === "string" || part === "boolean") types.add(part);
    else if (part !== "null") words.add(part.replace(/^["']|["']$/g, ""));
  }
  return { types, words };
}

/** Longest text a hook may put on the host's screen per row. */
export const HOOK_TEXT_MAX = 120;

/**
 * Checks one value a code artifact returned for an extension point: a
 * finite number, a short string, a boolean or a listed word, as `returns`
 * says, or null for "nothing here". Anything else becomes null, so the host
 * draws only what its own type allows.
 */
export function checkHookValue(m: ContractManifest, point: string, value: unknown): string | number | boolean | null {
  const ep = m.extensionPoints[point];
  if (!ep || value === null || value === undefined) return null;
  const { types, words } = parseReturns(ep.returns);
  if (typeof value === "number") return types.has("number") && Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return types.has("boolean") ? value : null;
  if (typeof value === "string") {
    if (words.has(value)) return value;
    return types.has("string") ? value.slice(0, HOOK_TEXT_MAX) : null;
  }
  return null;
}

export type LayoutArrangement = { order: string[]; hidden: string[]; labels: Record<string, string> };

/**
 * Checks an arrangement for one of the host's layouts: known sections only,
 * each once, the ones left out kept in the host's order at the end; required
 * sections are never hidden; renamed labels are short plain text.
 */
export function checkLayout(m: ContractManifest, id: string, value: unknown): LayoutArrangement | null {
  const l = m.layouts?.[id];
  if (!l) return null;
  const all = Object.keys(l.sections);
  const v = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const order: string[] = [];
  for (const s of Array.isArray(v.order) ? v.order : []) if (typeof s === "string" && all.includes(s) && !order.includes(s)) order.push(s);
  for (const s of all) if (!order.includes(s)) order.push(s);
  const hidden = (Array.isArray(v.hidden) ? v.hidden : []).filter((s): s is string => typeof s === "string" && all.includes(s) && !l.sections[s].required);
  const labels: Record<string, string> = {};
  const raw = v.labels && typeof v.labels === "object" && !Array.isArray(v.labels) ? (v.labels as Record<string, unknown>) : {};
  for (const [s, t] of Object.entries(raw)) if (all.includes(s) && typeof t === "string" && t.trim() && !/[<>]/.test(t)) labels[s] = t.trim().slice(0, 40);
  return { order, hidden: [...new Set(hidden)], labels };
}
