import { z } from "zod";
import { own, problem, type Problem } from "@bisque/core";
import type { ContractManifest } from "./manifest";
import { metricProblems } from "./metrics";

/**
 * The shape of a manifest as the validators and the conductor read it. A
 * manifest built with `toManifest` always fits; one that arrives over
 * `bisque push` or from a file is checked against this before it is stored,
 * so a malformed one is refused at the door instead of failing every later
 * proposal. Objects are loose: keys added by a newer SDK pass through and
 * stay in the hash.
 */
const name = z.string().min(1).max(80);
const roles = z.union([z.literal("*"), z.array(z.string().max(80))]);
const record = <T extends z.ZodType>(v: T) => z.record(name, v);
const FieldDescriptor = z.looseObject({
  type: z.enum(["string", "number", "boolean", "date", "datetime", "enum", "array", "object", "unknown"]),
  nullable: z.boolean(),
  enum: z.array(z.string()).optional(),
  ref: name.optional(),
  label: z.string().optional(),
  unit: z.string().optional(),
  describe: z.string().optional(),
  renamedFrom: name.optional(),
});
const Resource = z.looseObject({
  derived: z.boolean(),
  read: roles,
  share: z.array(name),
  fields: record(FieldDescriptor),
  cap: z.number().int().positive().optional(),
  key: name.optional(),
  label: z.string().optional(),
  describe: z.string().optional(),
});
const Intent = z.looseObject({
  policy: z.enum(["silent", "toast-undo", "confirm"]),
  batch: z.number().int().min(1),
  roles,
  destructive: z.boolean(),
  money: z.boolean(),
  args: z.record(z.string(), z.unknown()),
  rate: z.looseObject({ perMinute: z.number().int().min(1) }).optional(),
  automate: z.literal(true).optional(),
});
const ThemeToken = z.union([z.literal("color"), z.literal("length"), z.array(z.string().max(64)).min(1)]);
const RoleDecl = z.looseObject({ reads: roles.optional(), intents: roles.optional(), workspace: z.boolean().optional() });

export const ManifestSchema = z.looseObject({
  format: z.literal(1),
  app: name,
  version: z.string().min(1).max(40),
  locales: z.array(z.string().max(10)).min(1),
  defaultLocale: z.string().max(10),
  glossary: record(z.string()),
  resources: record(Resource),
  intents: record(Intent),
  navigation: record(z.looseObject({ args: z.record(z.string(), z.unknown()) })),
  context: record(z.looseObject({ type: FieldDescriptor, pages: z.array(z.string()) })),
  slots: record(z.looseObject({ accepts: z.array(z.enum(["spec", "code", "page"])), size: z.enum(["wide", "narrow"]), context: z.array(name), starters: z.array(z.string()) })),
  components: record(z.unknown()),
  extensionPoints: record(z.unknown()),
  theme: record(ThemeToken),
  roles: record(RoleDecl).optional(),
  automations: z
    .looseObject({
      cadence: z.enum(["hour", "day"]),
      channels: record(z.looseObject({})),
      roles,
      maxPerUser: z.number().int().min(1),
      timeZone: z.string().min(1),
    })
    .optional(),
  metrics: record(z.looseObject({ label: z.string() })).optional(),
});

/**
 * Problems with a manifest that did not come from `toManifest`: its shape,
 * then the references between its parts (a ref to a resource it lacks, a
 * shared field that is not a field, a slot context it does not declare).
 */
export function validateManifest(input: unknown): Problem[] {
  const parsed = ManifestSchema.safeParse(input);
  if (!parsed.success) return parsed.error.issues.slice(0, 20).map((i) => problem(i.path.map(String).join("."), "schema", i.message));
  const m = parsed.data as unknown as ContractManifest;
  const P: Problem[] = [];
  if (!m.locales.includes(m.defaultLocale)) P.push(problem("defaultLocale", "locale", `${m.defaultLocale} is not one of locales`));
  for (const [r, res] of Object.entries(m.resources)) {
    for (const [f, d] of Object.entries(res.fields)) {
      if (d.ref && !own(m.resources, d.ref)) P.push(problem(`resources.${r}.fields.${f}.ref`, "unknown_resource", `references ${d.ref}, which is not a resource`));
      if (d.type === "enum" && !d.enum?.length) P.push(problem(`resources.${r}.fields.${f}.enum`, "schema", "an enum field lists its values"));
    }
    for (const f of res.share) if (!own(res.fields, f)) P.push(problem(`resources.${r}.share`, "unknown_field", `shares ${f}, which is not a field`));
    if (res.key && !own(res.fields, res.key)) P.push(problem(`resources.${r}.key`, "unknown_field", `key ${res.key} is not a field`));
  }
  for (const [s, slot] of Object.entries(m.slots))
    for (const c of slot.context) if (!own(m.context, c)) P.push(problem(`slots.${s}.context`, "context", `uses context ${c}, which is not declared`));
  for (const [role, r] of Object.entries(m.roles ?? {})) {
    if (Array.isArray(r.reads)) for (const x of r.reads) if (!own(m.resources, x)) P.push(problem(`roles.${role}.reads`, "unknown_resource", `${x} is not a resource`));
    if (Array.isArray(r.intents)) for (const x of r.intents) if (!own(m.intents, x)) P.push(problem(`roles.${role}.intents`, "unknown_intent", `${x} is not an intent`));
  }
  P.push(...metricProblems(m.metrics, m.resources));
  for (const [i, d] of Object.entries(m.intents))
    if (d.automate && (d.policy === "confirm" || d.destructive || d.money))
      P.push(problem(`intents.${i}.automate`, "schema", "confirm, destructive and money intents cannot run unattended"));
  return P;
}
