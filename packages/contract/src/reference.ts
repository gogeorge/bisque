import type { Role } from "@bisque/core";
import { canAct, canRead, type ContractManifest, type FieldDescriptor, type JsonSchema } from "./manifest";
import { isRatio, metricDefinition } from "./metrics";

/**
 * The text the model sees about the host (Fig. 3, §6.8). Generated from the
 * manifest so the model's idea of what exists cannot drift from the runtime.
 * Deterministic and sorted: it sits behind a prompt-cache breakpoint, and any
 * byte change would invalidate the cache.
 *
 * It never contains record values. Shared lookup values are rendered
 * separately by {@link sharedValuesSection}, because they vary per tenant.
 */
export type ReferenceOptions = {
  /** Leave out what this role cannot read or do: the model proposes nothing the host would refuse it for. */
  role?: Role;
  /**
   * Resources to describe field by field; the others readable are named in
   * one line. For contracts too large to send whole (see {@link focusResources}).
   */
  detail?: string[];
};

function resourceBlock(m: ContractManifest, name: string): string[] {
  const r = m.resources[name];
  const lines = [`resource ${name}${r.derived ? " (derived)" : ""}${r.describe ? `: ${r.describe}` : ""}`];
  lines.push(
    `  ${Object.entries(r.fields)
      .map(([f, d]) => fieldLine(f, d))
      .join(", ")}`,
  );
  const extras: string[] = [];
  if (r.key) extras.push(`key ${r.key}`);
  if (r.cap) extras.push(`row cap ${r.cap}`);
  if (r.share.length) extras.push(`shared values: ${r.share.join(", ")} (listed below)`);
  if (extras.length) lines.push(`  ${extras.join("; ")}`);
  return lines;
}

export function buildReference(m: ContractManifest, opts: ReferenceOptions = {}): string {
  const lines: string[] = [];
  lines.push(`host app: ${m.app} (contract ${m.version}); locales: ${m.locales.join(", ")} (default ${m.defaultLocale})`);
  lines.push("");
  const readable = Object.keys(m.resources)
    .sort()
    .filter((name) => !opts.role || canRead(m, opts.role, name));
  const detail = opts.detail ? new Set(opts.detail) : null;
  for (const name of readable) if (!detail || detail.has(name)) lines.push(...resourceBlock(m, name));
  const rest = detail ? readable.filter((n) => !detail.has(n)) : [];
  if (rest.length)
    lines.push(
      `more resources, fields not listed here (use one only when the user clearly means it; the host's checks name its fields): ${rest.map((n) => (m.resources[n].label && m.resources[n].label !== n ? `${n} (${m.resources[n].label})` : n)).join(", ")}`,
    );
  const metrics = Object.keys(m.metrics ?? {})
    .sort()
    .filter((n) => {
      const d = m.metrics![n];
      const res = isRatio(d) ? (m.metrics![d.ratio[0]] as { resource?: string } | undefined)?.resource : d.resource;
      return !opts.role || !res || canRead(m, opts.role, res);
    });
  if (metrics.length) {
    lines.push("");
    lines.push('metrics (the host\'s own definitions; measure them as { "metric": name, "as": col } instead of rebuilding them from fields):');
    for (const n of metrics) {
      const d = m.metrics![n];
      const res = isRatio(d) ? (m.metrics![d.ratio[0]] as { resource?: string } | undefined)?.resource : d.resource;
      lines.push(`metric ${n} = "${d.label}" on ${res ?? "?"}: ${metricDefinition(n, m.metrics!)}${d.format ? ` [${d.format}]` : ""}${d.describe ? ` — ${d.describe}` : ""}`);
    }
  }
  if (Object.keys(m.glossary).length) {
    lines.push("");
    for (const [term, def] of Object.entries(m.glossary).sort(([a], [b]) => a.localeCompare(b))) lines.push(`glossary: ${term} = ${def}`);
  }
  const intents = Object.keys(m.intents)
    .sort()
    .filter((i) => !opts.role || canAct(m, opts.role, i));
  if (intents.length) {
    lines.push("");
    for (const name of intents) {
      const i = m.intents[name];
      lines.push(`intent ${name} [${i.policy}${i.batch > 1 ? `, batch ≤ ${i.batch}` : ""}${i.automate ? ", automatable" : ""}]${i.describe ? `: ${i.describe}` : ""}`);
      lines.push(`  args: ${schemaLine(i.args)}`);
    }
  }
  const navs = Object.keys(m.navigation).sort();
  if (navs.length) {
    lines.push("");
    for (const name of navs) lines.push(`navigation ${name}(${schemaLine(m.navigation[name].args)})${m.navigation[name].describe ? `: ${m.navigation[name].describe}` : ""}`);
  }
  if (Object.keys(m.context).length) {
    lines.push("");
    for (const [k, c] of Object.entries(m.context).sort(([a], [b]) => a.localeCompare(b)))
      lines.push(`context ${k}: ${c.type.type}${c.describe ? ` (${c.describe})` : ""}${c.when ? `, when ${c.when}` : ""}`);
  }
  if (Object.keys(m.slots).length) {
    lines.push("");
    for (const [id, s] of Object.entries(m.slots).sort(([a], [b]) => a.localeCompare(b)))
      lines.push(`slot ${id}: accepts ${s.accepts.join("|")}, ${s.size}${s.context.length ? `, context: ${s.context.join(", ")}` : ""}${s.label ? ` (${s.label})` : ""}`);
  }
  if (Object.keys(m.theme ?? {}).length) {
    lines.push("");
    for (const [n, t] of Object.entries(m.theme).sort(([a], [b]) => a.localeCompare(b))) {
      const meta = m.themeMeta?.[n];
      const type = Array.isArray(t) ? `enum(${t.join("|")})` : t === "color" ? "color (#rrggbb)" : "length (e.g. 8px)";
      const notes = [meta?.label, meta?.describe].filter(Boolean).join("; ");
      lines.push(`theme ${n}: ${type}${notes ? ` (${notes})` : ""}`);
    }
  }
  if (m.automations) {
    const a = m.automations;
    lines.push("");
    lines.push(
      `automations: checked ${a.cadence === "hour" ? "every hour" : "once a day, in the morning"} (${a.timeZone}); at most ${a.maxPerUser} per user${a.roles === "*" ? "" : `; roles: ${a.roles.join(", ")}`}`,
    );
    for (const [n, ch] of Object.entries(a.channels).sort(([x], [y]) => x.localeCompare(y)))
      lines.push(`channel ${n}${ch.label || ch.describe ? `: ${[ch.label, ch.describe].filter(Boolean).join("; ")}` : ""} (delivers to the automation's owner only)`);
  }
  if (Object.keys(m.components).length) {
    lines.push("");
    for (const [n, c] of Object.entries(m.components).sort(([a], [b]) => a.localeCompare(b)))
      lines.push(`host component ${n}(${schemaLine(c.props)})${c.describe ? `: ${c.describe}` : ""}`);
  }
  return lines.join("\n");
}

function fieldLine(f: string, d: FieldDescriptor): string {
  let t: string = d.ref ? `-> ${d.ref}` : d.type === "enum" ? `enum(${d.enum!.join("|")})` : d.type;
  if (d.nullable) t += "?";
  const notes = [d.unit, d.describe].filter(Boolean).join("; ");
  return `${f}: ${t}${notes ? ` (${notes})` : ""}`;
}

function schemaLine(js: JsonSchema): string {
  const props = (js.properties ?? {}) as Record<string, Record<string, unknown>>;
  const required = new Set((js.required ?? []) as string[]);
  return Object.entries(props)
    .map(([k, p]) => `${k}${required.has(k) ? "" : "?"}: ${typeOf(p)}`)
    .join(", ");
}

function typeOf(p: Record<string, unknown>): string {
  if (Array.isArray(p.enum)) return (p.enum as unknown[]).join("|");
  if (Array.isArray(p.anyOf)) return (p.anyOf as Record<string, unknown>[]).map(typeOf).join("|");
  if (p.type === "array") return `${typeOf((p.items ?? {}) as Record<string, unknown>)}[]${p.maxItems ? ` (≤${p.maxItems})` : ""}`;
  if (p.type === "string" && p.format) return String(p.format);
  if (p.type === "string" && p.maxLength) return `string(≤${p.maxLength})`;
  if (p.type === "number" && (p.minimum !== undefined || p.maximum !== undefined)) return `number(${p.minimum ?? ""}..${p.maximum ?? ""})`;
  return Array.isArray(p.type) ? (p.type as string[]).join("|") : String(p.type ?? "any");
}

export type SharedValues = Record<string, string[]>;

/**
 * `values(key_accounts.name): ["Alder Foods", "Brightway Markets", …]` — host-shared lookup
 * values only (P1 exception a). They come from records, which anyone who can
 * type a customer name can write, so each one is a JSON string: a comma,
 * quote or line break inside a name stays inside it, and cannot add a list
 * entry or a line that reads like the reference. Control characters are
 * removed and each name is cut at 120 characters.
 */
export function sharedValuesSection(values: SharedValues, maxPerField = 200): string {
  const keys = Object.keys(values).sort();
  if (!keys.length) return "";
  const clean = (x: unknown) =>
    String(x)
      // biome-ignore lint/suspicious/noControlCharactersInRegex: removing control characters is the point.
      .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
      .trim()
      .slice(0, 120);
  return keys
    .map((k) => {
      const v = values[k];
      const shown = v.slice(0, maxPerField).map((x) => JSON.stringify(clean(x)));
      return `values(${k}): [${shown.join(", ")}${v.length > maxPerField ? `, … (${v.length - maxPerField} more)` : ""}]`;
    })
    .join("\n");
}

/**
 * Which resources to describe in full when the whole contract is larger
 * than `budget` characters, or null when it all fits. Large hosts declare
 * hundreds of tables: sending every field with every request costs tokens
 * and, per text-to-SQL benchmarks on enterprise schemas, accuracy. The
 * resources the user's words point at come first (names, labels, fields,
 * and the metrics and glossary terms they use), then the tables they
 * reference or are referenced by, so joins stay possible. Resources the
 * draft being revised reads are always in.
 */
export function focusResources(m: ContractManifest, o: { role?: Role; prompt: string; reads?: string[]; budget: number }): string[] | null {
  const readable = Object.keys(m.resources)
    .sort()
    .filter((n) => !o.role || canRead(m, o.role, n));
  const size = new Map(readable.map((n) => [n, resourceBlock(m, n).join("\n").length + 1]));
  const total = [...size.values()].reduce((a, b) => a + b, 0);
  if (total <= o.budget) return null;
  const tokens = (x: string) =>
    fold(x)
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 3)
      .map((w) => (w.length > 4 && w.endsWith("s") ? w.slice(0, -1) : w));
  const said = new Set(tokens(o.prompt));
  const hit = (text: string | undefined) => (text ? tokens(text).filter((w) => said.has(w)).length : 0);
  const score = new Map<string, number>();
  const bump = (n: string, by: number) => size.has(n) && score.set(n, (score.get(n) ?? 0) + by);
  for (const n of readable) {
    const r = m.resources[n];
    bump(n, 3 * (hit(n.replace(/_/g, " ")) + hit(r.label)) + 0.5 * hit(r.describe));
    for (const [f, d] of Object.entries(r.fields)) bump(n, hit(f.replace(/_/g, " ")) + hit(d.label) + 0.25 * hit(d.describe));
  }
  for (const d of Object.values(m.metrics ?? {})) {
    const res = isRatio(d) ? (m.metrics?.[d.ratio[0]] as { resource?: string } | undefined)?.resource : d.resource;
    if (res && hit(d.label)) bump(res, 3);
  }
  for (const [term, def] of Object.entries(m.glossary)) if (hit(term)) for (const n of readable) if (def.includes(n)) bump(n, 3);
  for (const n of o.reads ?? []) bump(n, 100);

  const ranked = readable.filter((n) => (score.get(n) ?? 0) > 0).sort((a, b) => (score.get(b) ?? 0) - (score.get(a) ?? 0) || a.localeCompare(b));
  const picked = new Set<string>(o.reads?.filter((n) => size.has(n)) ?? []);
  let used = [...picked].reduce((a, n) => a + size.get(n)!, 0);
  const take = (n: string) => {
    if (picked.has(n) || used + size.get(n)! > o.budget) return;
    picked.add(n);
    used += size.get(n)!;
  };
  for (const n of ranked) take(n);
  // Neighbours along references, for the joins a question usually needs.
  for (const n of [...picked]) {
    for (const d of Object.values(m.resources[n].fields)) if (d.ref && size.has(d.ref)) take(d.ref);
    for (const other of readable) if (Object.values(m.resources[other].fields).some((d) => d.ref === n)) take(other);
  }
  return [...picked].sort();
}

/** The most shared values per field one request carries; the protocol refuses more than 500. */
export const MAX_SHARED_PER_FIELD = 200;

const fold = (x: string) =>
  x
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

/**
 * The shared values one request sends: at most {@link MAX_SHARED_PER_FIELD}
 * per field, the names the user's words mention first, each cut to the
 * protocol's 120 characters. A tenant with thousands of customers used to
 * send all of them, and the conductor refused every request past 500. The
 * model only needs the names to write a filter; `match` still resolves the
 * user's words against every value, on the host.
 */
export function pickSharedValues(all: SharedValues, prompt: string, max = MAX_SHARED_PER_FIELD): SharedValues {
  const words = fold(prompt)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3);
  const said = fold(prompt);
  const out: SharedValues = {};
  for (const [k, values] of Object.entries(all)) {
    const unique = [...new Set(values.map((v) => String(v).trim().slice(0, 120)).filter(Boolean))];
    const parts = unique.map((v) => fold(v).split(/[^\p{L}\p{N}]+/u));
    // A word counts as much as it is rare: "alder" names one customer, "customer" names them all.
    const hits = words.map((w) => parts.map((ps) => ps.some((p) => p.startsWith(w))));
    const weight = hits.map((h) => 1 / Math.max(1, h.filter(Boolean).length));
    const score = unique.map((v, i) => hits.reduce((a, h, j) => a + (h[i] ? weight[j] : 0), 0) + (said.includes(fold(v)) ? 2 : 0));
    out[k] = unique
      .map((v, i) => [v, score[i], i] as const)
      .sort((a, b) => b[1] - a[1] || a[2] - b[2])
      .slice(0, max)
      .map(([v]) => v);
  }
  return out;
}

/** Every `resource.field` the host shares. Anything not in this list must never reach the model. */
export function sharedFieldKeys(m: ContractManifest): string[] {
  return Object.entries(m.resources).flatMap(([r, res]) => res.share.map((f) => `${r}.${f}`));
}
