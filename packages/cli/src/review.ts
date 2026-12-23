import { PRODUCT } from "@bisquejs/core";
import { aggregateOnlyKeys, discloseOverText, extensionPoint, sharedFieldKeys, type ContractManifest, type JsonSchema } from "@bisquejs/contract";
import { qualityFormula } from "./introspect";

/**
 * Fixture checks a host exports next to its contract (`export const fixtures`
 * in bisque.config.ts). A derived resource must reproduce the number the
 * host's own screen shows for a fixture, or users will see two different
 * "sales" (issue I3, H7).
 */
export type DerivedFixture = {
  label: string;
  resource: string;
  field: string;
  rows: () => Record<string, unknown>[] | Promise<Record<string, unknown>[]>;
  where?: (row: Record<string, unknown>) => boolean;
  /** What the host's own screen shows for the same fixture. */
  expected: number | (() => number | Promise<number>);
};
export type BisqueFixtures = { derived?: DerivedFixture[] };

export type ReviewItem = {
  id: string;
  section: "EXPOSED" | "EXCLUDED" | "SHARED WITH MODEL" | "AGGREGATE ONLY" | "CUSTOMIZABLE" | "INTENTS" | "AUTOMATIONS" | "DERIVED" | "UNREVIEWED";
  text: string;
  /** ok: nothing to do. risky: needs the signer's acknowledgement. blocking: must be fixed; cannot be signed away. */
  level: "ok" | "info" | "risky" | "blocking";
  note?: string;
};

export type ReviewRecord = {
  app: string;
  version: string;
  contractHash: string;
  signer: string;
  signedAt: string;
  /** Risky item ids the signer acknowledged. */
  acknowledged: string[];
};

export type Introspected = { excluded: { table: string; reason: string }[]; excludedFields: { table: string; field: string; reason: string }[] };

function unbounded(name: string, s: JsonSchema | undefined, path = ""): string[] {
  if (!s || typeof s !== "object") return [];
  const out: string[] = [];
  const at = path ? `${path}` : name;
  if (Array.isArray(s.anyOf)) for (const x of s.anyOf as JsonSchema[]) out.push(...unbounded(name, x, path));
  // Identifiers are checked by the host function itself; free text is what needs a bound.
  const idLike = /(^id$|Id$|Ids$|_id$|_ids$)/.test(at.replace(/\[\]$/g, "").split(".").pop() ?? "");
  if (s.type === "string" && s.maxLength == null && !s.enum && !s.format && s.const == null && !s.pattern && !idLike) out.push(at);
  if (s.type === "array") {
    if (s.maxItems == null) out.push(`${at}[]`);
    out.push(...unbounded(name, s.items as JsonSchema, `${at}[]`));
  }
  if (s.type === "object") for (const [k, v] of Object.entries((s.properties ?? {}) as Record<string, JsonSchema>)) out.push(...unbounded(name, v, path ? `${path}.${k}` : k));
  return [...new Set(out)];
}

export async function runDerivedChecks(
  fx: BisqueFixtures | undefined,
): Promise<{ label: string; resource: string; field: string; actual: number; expected: number; ok: boolean }[]> {
  const out = [];
  for (const d of fx?.derived ?? []) {
    const rows = (await d.rows()).filter((r) => (d.where ? d.where(r) : true));
    const actual = Math.round(rows.reduce((a, r) => a + (Number(r[d.field]) || 0), 0) * 100) / 100;
    const expected = Math.round((typeof d.expected === "function" ? await d.expected() : d.expected) * 100) / 100;
    out.push({ label: d.label, resource: d.resource, field: d.field, actual, expected, ok: Math.abs(actual - expected) < 0.005 });
  }
  return out;
}

export function contractQuality(m: ContractManifest): { score: number; describedShare: number; glossaryTerms: number; derived: number } {
  const fields = Object.values(m.resources).flatMap((r) =>
    Object.entries(r.fields)
      .filter(([f]) => f !== "id")
      .map(([, d]) => d),
  );
  const described = fields.filter((d) => d.describe || d.label || d.ref).length;
  const describedShare = fields.length ? described / fields.length : 0;
  const glossaryTerms = Object.keys(m.glossary ?? {}).length;
  const derived = Object.values(m.resources).filter((r) => r.derived).length;
  return { ...qualityFormula(describedShare, glossaryTerms, derived, 0), describedShare, glossaryTerms, derived };
}

const fmt = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * The review sheet (§7.7). Everything a human must look at on one page,
 * because the contract is the security boundary and an agent may have
 * written it.
 */
export async function buildReview(m: ContractManifest, opts: { fixtures?: BisqueFixtures; introspected?: Introspected } = {}): Promise<ReviewItem[]> {
  const items: ReviewItem[] = [];
  const exposed = Object.entries(m.resources).map(([r, d]) => (d.derived ? `${r}(derived)` : `${r}(${Object.keys(d.fields).length} fields)`));
  items.push({ id: "exposed", section: "EXPOSED", text: exposed.join(" "), level: "info" });
  if (opts.introspected) {
    const ex = [...opts.introspected.excluded.map((e) => e.table), ...opts.introspected.excludedFields.map((e) => `${e.table}.${e.field}`)];
    if (ex.length) items.push({ id: "excluded", section: "EXCLUDED", text: ex.join(", "), level: "risky", note: "confirm" });
  }
  for (const key of sharedFieldKeys(m))
    items.push({ id: `share:${key}`, section: "SHARED WITH MODEL", text: `${key} (values: share)`, level: "risky", note: "confirm: these values reach the model" });
  for (const key of aggregateOnlyKeys(m))
    items.push({ id: `aggregate:${key}`, section: "AGGREGATE ONLY", text: `${key} over at least ${discloseOverText(m, key.slice(0, key.indexOf(".")))}`, level: "info" });
  for (const [id, s] of Object.entries(m.surfaces ?? {})) {
    const fixed = s.order.filter((k) => s.items[k].required);
    items.push({
      id: `surface:${id}`,
      section: "CUSTOMIZABLE",
      text: `${id}: users may ${s.allow.join(", ")}${fixed.length ? `; always shown: ${fixed.join(", ")}` : ""}`,
      level: "info",
    });
  }
  for (const id of Object.keys(m.extensionPoints)) {
    const p = extensionPoint(m, id);
    if (p) items.push({ id: `point:${id}`, section: "CUSTOMIZABLE", text: `${id}: one ${p.returns} for each ${p.row} row`, level: "info" });
  }
  for (const [name, i] of Object.entries(m.intents)) {
    const loose = unbounded(name, i.args as JsonSchema);
    let level: ReviewItem["level"] = "ok",
      note = "ok";
    if (i.money && i.policy !== "confirm") {
      level = "blocking";
      note = "writes money: needs confirm";
    } else if (i.destructive && i.policy !== "confirm") {
      level = "blocking";
      note = "destructive: needs confirm";
    } else if (i.policy === "silent") {
      level = "risky";
      note = "writes without telling the user";
    } else if (loose.length) {
      level = "risky";
      note = `unbounded args: ${loose.join(", ")}`;
    }
    items.push({ id: `intent:${name}:${i.policy}`, section: "INTENTS", text: `${name.padEnd(16)}${i.policy.padEnd(12)}`, level, note });
  }
  if (m.automations) {
    const a = m.automations;
    items.push({
      id: "automations",
      section: "AUTOMATIONS",
      text: `run ${a.cadence === "hour" ? "hourly" : "daily"} (${a.timeZone}), ≤ ${a.maxPerUser} per user, roles ${a.roles === "*" ? "all" : a.roles.join(", ")}`,
      level: "info",
    });
    for (const ch of Object.keys(a.channels))
      items.push({
        id: `channel:${ch}`,
        section: "AUTOMATIONS",
        text: `channel ${ch}`,
        level: "risky",
        note: "confirm: sends rows out of the app, to each automation's owner only",
      });
    for (const [name, i] of Object.entries(m.intents))
      if (i.automate)
        items.push({ id: `automate:${name}`, section: "AUTOMATIONS", text: `${name} automate`, level: "risky", note: "confirm: runs unattended, with no toast or undo" });
  }
  const checks = await runDerivedChecks(opts.fixtures);
  for (const [r, d] of Object.entries(m.resources)) {
    if (!d.derived) continue;
    const mine = checks.filter((c) => c.resource === r);
    if (!mine.length) items.push({ id: `derived:${r}`, section: "DERIVED", text: `${r}: no fixture check`, level: "risky", note: "add one to fixtures.derived" });
    for (const c of mine)
      items.push({
        id: `derived:${r}:${c.label}`,
        section: "DERIVED",
        text: `${r}.${c.field}  ${c.label} Σ ${fmt(c.actual)}${c.ok ? " = host screen ✓" : ` ≠ host screen ${fmt(c.expected)}`}`,
        level: c.ok ? "ok" : "blocking",
        note: c.ok ? undefined : "re-use the host's own calculation",
      });
  }
  const undescribed = Object.entries(m.resources).flatMap(([r, d]) =>
    Object.entries(d.fields)
      .filter(([f, x]) => f !== "id" && !x.describe && !x.label && !x.ref)
      .map(([f]) => `${r}.${f}`),
  );
  if (undescribed.length)
    items.push({ id: "undescribed", section: "UNREVIEWED", text: `${undescribed.length} fields without a description or label`, level: "info", note: "read" });
  return items;
}

export function formatReview(m: ContractManifest, items: ReviewItem[], signed: ReviewRecord | null, hash: string): string {
  const status = signed && signed.contractHash === hash ? `signed by ${signed.signer} on ${signed.signedAt.slice(0, 10)}` : "not yet signed";
  const lines = [`${PRODUCT.name} review sheet: ${m.app} contract ${m.version} (${status})`];
  let last = "";
  for (const it of items) {
    const head = it.section === last ? "" : it.section;
    last = it.section;
    const mark = it.level === "ok" ? "ok" : it.level === "blocking" ? `✗ ${it.note}` : it.level === "risky" ? `<- ${it.note}` : it.note ? `<- ${it.note}` : "";
    lines.push(`${head.padEnd(20)}${it.text}${mark ? `   ${mark}` : ""}`.trimEnd());
  }
  const blocking = items.filter((i) => i.level === "blocking");
  if (blocking.length) lines.push(`\n${blocking.length} item(s) must be fixed before this contract can be signed.`);
  else if (!signed || signed.contractHash !== hash) lines.push(`Sign:  ${PRODUCT.cli} review --sign "you@${m.app}"     (blocks ${PRODUCT.cli} push until signed)`);
  return lines.join("\n");
}

export function signReview(m: ContractManifest, hash: string, items: ReviewItem[], signer: string, now = new Date()): ReviewRecord {
  const blocking = items.filter((i) => i.level === "blocking");
  if (blocking.length) throw new Error(`cannot sign: ${blocking.map((b) => `${b.text.trim()} (${b.note})`).join("; ")}`);
  if (!signer.trim()) throw new Error("--sign needs the signer's name or email");
  return {
    app: m.app,
    version: m.version,
    contractHash: hash,
    signer: signer.trim(),
    signedAt: now.toISOString(),
    acknowledged: items.filter((i) => i.level === "risky").map((i) => i.id),
  };
}

/** Risky items present now that the signature did not cover. */
export function unacknowledged(items: ReviewItem[], r: ReviewRecord | null): ReviewItem[] {
  const ack = new Set(r?.acknowledged ?? []);
  return items.filter((i) => i.level === "risky" && !ack.has(i.id));
}
