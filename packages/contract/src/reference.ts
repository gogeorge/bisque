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
export function buildReference(m: ContractManifest, opts: { role?: Role } = {}): string {
  const lines: string[] = [];
  lines.push(`host app: ${m.app} (contract ${m.version}); locales: ${m.locales.join(", ")} (default ${m.defaultLocale})`);
  lines.push("");
  for (const name of Object.keys(m.resources).sort()) {
    if (opts.role && !canRead(m, opts.role, name)) continue;
    const r = m.resources[name];
    const head = `resource ${name}${r.derived ? " (derived)" : ""}${r.describe ? `: ${r.describe}` : ""}`;
    lines.push(head);
    const fields = Object.entries(r.fields).map(([f, d]) => fieldLine(f, d));
    lines.push(`  ${fields.join(", ")}`);
    const extras: string[] = [];
    if (r.key) extras.push(`key ${r.key}`);
    if (r.cap) extras.push(`row cap ${r.cap}`);
    if (r.share.length) extras.push(`shared values: ${r.share.join(", ")} (listed below)`);
    if (extras.length) lines.push(`  ${extras.join("; ")}`);
  }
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
 * `values(key_accounts.name): ["Metro", "TABAC", …]` — host-shared lookup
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

/** Every `resource.field` the host shares. Anything not in this list must never reach the model. */
export function sharedFieldKeys(m: ContractManifest): string[] {
  return Object.entries(m.resources).flatMap(([r, res]) => res.share.map((f) => `${r}.${f}`));
}
