import type { Role } from "@bisquejs/core";
import { canAct, canRead, discloseOverText, extensionPoint, type ContractManifest, type FieldDescriptor, type JsonSchema } from "./manifest";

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
    const guarded = Object.keys(r.fields).filter((f) => r.fields[f].disclose);
    if (guarded.length)
      extras.push(
        `aggregate only: ${guarded.join(", ")} (use only as a sum, avg or count measure; never in select, groupBy or where, nor any other measure; a result over fewer than ${discloseOverText(m, name)} is empty)`,
      );
    if (extras.length) lines.push(`  ${extras.join("; ")}`);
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
  const points = Object.keys(m.extensionPoints ?? {})
    .filter((p) => extensionPoint(m, p))
    .sort();
  if (Object.keys(m.surfaces ?? {}).length || points.length) {
    lines.push("");
    for (const [id, s] of Object.entries(m.surfaces ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
      const items = s.order.map((k) => {
        const i = s.items[k];
        const label = typeof i.label === "string" ? i.label : i.label[m.defaultLocale];
        return `${k} "${label}"${i.required ? " (always shown)" : ""}`;
      });
      lines.push(`surface ${id}: users may ${s.allow.join(", ")}${note(s)}; items in order: ${items.join(", ")}`);
    }
    for (const id of points) {
      const p = extensionPoint(m, id)!;
      lines.push(`extension point ${id}: one ${p.returns} for each ${p.row} row${note(p)}`);
    }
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
  lines.push("");
  lines.push(
    m.turbo === false ? "turbo: off for this app (no code artifacts)" : "turbo: code artifacts allowed in any slot that accepts spec, page or code, when the user turns turbo on",
  );
  if (Object.keys(m.components).length) {
    lines.push("");
    for (const [n, c] of Object.entries(m.components).sort(([a], [b]) => a.localeCompare(b)))
      lines.push(`host component ${n}(${schemaLine(c.props)})${c.describe ? `: ${c.describe}` : ""}`);
  }
  return lines.join("\n");
}

function note(x: { label?: string; describe?: string }): string {
  const words = [x.label, x.describe].filter(Boolean).join("; ");
  return words ? ` (${words})` : "";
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

/** `values(key_accounts.name): Metro, TABAC, …` — host-shared lookup values only (P1 exception a). */
export function sharedValuesSection(values: SharedValues, maxPerField = 200): string {
  const keys = Object.keys(values).sort();
  if (!keys.length) return "";
  return keys
    .map((k) => {
      const v = values[k];
      const shown = v.slice(0, maxPerField).join(", ");
      return `values(${k}): ${shown}${v.length > maxPerField ? `, … (${v.length - maxPerField} more)` : ""}`;
    })
    .join("\n");
}

/** Every `resource.field` the host shares. Anything not in this list must never reach the model. */
export function sharedFieldKeys(m: ContractManifest): string[] {
  return Object.entries(m.resources).flatMap(([r, res]) => res.share.map((f) => `${r}.${f}`));
}
