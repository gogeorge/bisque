import type { SqlColumn, SqlTable } from "./sql";

/**
 * Turns parsed migrations into a contract draft plus the list of things a
 * human must decide (§7.3 S2). The draft is deliberately conservative:
 * system tables and internal-looking columns are left out (as comments, so
 * the reviewer sees them), and nothing is shared with the model.
 */
export type FieldPlan = { name: string; column: SqlColumn; include: boolean; reason?: string; warnings: string[] };
export type TablePlan = { name: string; table: SqlTable; include: boolean; reason?: string; fields: FieldPlan[]; refs: string[]; warnings: string[] };
export type Introspection = { tables: TablePlan[]; score: QualityScore };
export type QualityScore = { score: number; describedShare: number; glossaryTerms: number; derived: number };

const SYSTEM_TABLE = /^(audit_log|audit_logs|.*_audit|migrations?|schema_migrations|.*_logs?|sessions?|.*_tokens?|webhooks?|jobs?|.*_queue)$/i;
/** Singular too: Prisma names tables after their models, so accounts live in `User`. */
const USER_TABLE = /^(profiles?|users?|accounts?|memberships?)$/i;
const INTERNAL_COLUMN = /(password|secret|token|api_key|apikey|hash|salt|storage_path|_path$|ip_address|user_agent|raw_|^internal_|_internal$)/i;
const AUDIT_COLUMN = /^(created_by|updated_by|deleted_by)$/;
const QUANTITY = /(qty|quantity|amount|price|value|cost|total|count|weight|volume|duration|days|hours)/i;
const MONTHISH = /(^|_)(month|period|ym)$/i;

/** A database name as a contract may spell it: `OrderLine` is order_line, `userID` is user_id. */
export function contractName(name: string): string {
  const s = name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return /^[a-z]/.test(s) ? s : `x_${s}`;
}

/** Contract names for a list of database names, kept apart when two would end up the same. */
function contractNames(names: string[]): Map<string, string> {
  // A name that needs no change keeps it, whatever its neighbours turn into.
  const taken = new Set(names.filter((n) => contractName(n) === n));
  const out = new Map([...taken].map((n) => [n, n]));
  for (const n of names) {
    if (out.has(n)) continue;
    const base = contractName(n);
    let name = base;
    for (let i = 2; taken.has(name); i++) name = `${base}_${i}`;
    taken.add(name);
    out.set(n, name);
  }
  return out;
}

export function planTables(tables: SqlTable[]): TablePlan[] {
  const tableNames = contractNames(tables.map((t) => t.name));
  const plans = tables.map((table): TablePlan => {
    const name = tableNames.get(table.name)!;
    const columnNames = contractNames(table.columns.map((c) => c.name));
    const warnings: string[] = [];
    let include = true,
      reason: string | undefined;
    if (SYSTEM_TABLE.test(name)) {
      include = false;
      reason = "system table";
    } else if (USER_TABLE.test(name)) {
      include = false;
      reason = "user accounts: personal data";
    } else if (table.schema !== "public") {
      include = false;
      reason = `schema ${table.schema}`;
    }
    const fields = table.columns.map((column): FieldPlan => {
      const w: string[] = [];
      const name = columnNames.get(column.name)!;
      if (INTERNAL_COLUMN.test(name)) return { name, column, include: false, reason: "looks internal", warnings: [`'${name}' looks internal: exclude?`] };
      if (AUDIT_COLUMN.test(name)) return { name, column, include: false, reason: "audit column", warnings: [] };
      if (column.type === "number" && QUANTITY.test(name) && !/\b(unit|in |pieces|boxes|ron|eur|usd|%|percent|days|hours|kg|g\b)/i.test(column.comment ?? ""))
        w.push(`'${name}' unit unknown`);
      if (MONTHISH.test(name) && column.type === "string" && !column.comment) w.push(`'${name}' format unknown`);
      if (column.type === "json") w.push(`'${name}' is JSON: describe its shape or exclude`);
      return { name, column, include: true, warnings: w };
    });
    if (fields.some((f) => f.name === "valid_from")) warnings.push("value depends on valid_from: consider a derived resource");
    return { name, table, include, reason, fields, refs: [], warnings };
  });
  const included = new Set(plans.filter((p) => p.include).map((p) => p.table.name));
  for (const p of plans) {
    for (const f of p.fields) {
      if (!f.column.references) continue;
      if (included.has(f.column.references)) p.refs.push(f.name);
      else if (f.include && p.include) f.warnings.push(`'${f.name}' references ${tableNames.get(f.column.references) ?? f.column.references}, which is excluded`);
    }
    const undescribed = p.fields.filter((f) => f.include && !f.column.comment && !f.column.references && f.column.name !== "id").length;
    if (p.include && undescribed) p.warnings.unshift(`${undescribed} fields have no description`);
  }
  return plans;
}

export function scorePlans(plans: TablePlan[], glossaryTerms = 0, derived = 0): QualityScore {
  const fields = plans.filter((p) => p.include).flatMap((p) => p.fields.filter((f) => f.include && f.column.name !== "id"));
  const described = fields.filter((f) => f.column.comment || f.column.references).length;
  const describedShare = fields.length ? described / fields.length : 0;
  const unresolved = plans.filter((p) => p.include).reduce((a, p) => a + p.warnings.length + p.fields.reduce((b, f) => b + f.warnings.length, 0), 0);
  return { ...qualityFormula(describedShare, glossaryTerms, derived, unresolved), describedShare, glossaryTerms, derived };
}

/**
 * The contract quality score (§7.3): a proxy, tracked over time by `check`.
 * Descriptions weigh most; glossary terms and derived resources matter
 * because they are what keeps the model from re-deriving business numbers.
 */
export function qualityFormula(describedShare: number, glossaryTerms: number, derived: number, warnings: number): { score: number } {
  const s = 45 * describedShare + 30 * Math.min(1, glossaryTerms / 4) + 15 * Math.min(1, derived / 1) + 10 * Math.max(0, 1 - warnings / 10);
  return { score: Math.round(s) };
}

const pad = (s: string, n: number) => (s.length >= n ? `${s} ` : s + " ".repeat(n - s.length));

/** The summary from §7.3 S2. */
export function formatIntrospection(plans: TablePlan[], score: QualityScore): string {
  const lines: string[] = [];
  for (const p of plans) {
    const n = p.fields.filter((f) => f.include).length;
    if (!p.include) {
      lines.push(`${pad(p.name, 16)}${pad(`${p.table.columns.length} fields`, 12)}✗ excluded by default (${p.reason})`);
      continue;
    }
    const head = `${pad(p.name, 16)}${pad(`${n} fields`, 12)}refs: ${p.refs.length ? p.refs.join(", ") : "—"}`;
    const warns = [...p.warnings, ...p.fields.flatMap((f) => f.warnings)];
    lines.push(warns.length ? `${pad(head, 46)}⚠ ${warns[0]}` : head);
    for (const w of warns.slice(1)) lines.push(`${" ".repeat(28)}⚠ ${w}`);
  }
  lines.push(
    `Contract quality score: ${score.score}/100 (descriptions ${Math.round(score.describedShare * 100)}%, glossary ${score.glossaryTerms} terms, derived ${score.derived})`,
  );
  return lines.join("\n");
}

function zodFor(c: SqlColumn): string {
  if (c.enum) return `z.enum(${JSON.stringify(c.enum)})`;
  switch (c.type) {
    case "number":
      return "z.number()";
    case "boolean":
      return "z.boolean()";
    case "date":
      return "z.string().date()";
    case "datetime":
      return "z.string().datetime({ offset: true })";
    case "array":
      return `z.array(${mapItem(c.sqlType)})`;
    case "json":
      return "z.unknown()";
    default:
      return "z.string()";
  }
}

function mapItem(sqlType: string): string {
  const t = sqlType.replace(/\[\]$/, "").toLowerCase();
  return /^(int|numeric|real|double|float|bigint|smallint)/.test(t) ? "z.number()" : "z.string()";
}

const q = (s: string) => JSON.stringify(s);
const key = (s: string) => (/^[A-Za-z_$][\w$]*$/.test(s) ? s : q(s));

/** Where a renamed table's rows live, as an entry for `tables` in @bisquejs/sql. */
function tableSource(p: TablePlan): string {
  const id = (n: string) => `"${n.replace(/"/g, '""')}"`;
  const columns = p.fields.filter((f) => f.include && f.name !== f.column.name).map((f) => `, ${id(f.column.name)} as ${id(f.name)}`);
  if (!columns.length && !p.table.name.includes(".")) return q(p.table.name);
  return `{ sql: ${q(`select *${columns.join("")} from ${id(p.table.name)}`)} }`;
}

/** Emits `bisque.config.ts`. Every judgement call is left as a visible TODO. */
export function emitContract(plans: TablePlan[], opts: { app: string; importFrom: string }): string {
  const out: string[] = [];
  out.push(`import { defineBisque, ref, z } from ${q(opts.importFrom)};`);
  out.push("");
  out.push("/**");
  out.push(" * Drafted by `bisque introspect --from supabase`. This is the security boundary");
  out.push(" * between your data and the model: read every line, then run `bisque review`.");
  out.push(" *");
  out.push(" * TODO(review): describe units and formats, add glossary terms, and promote");
  out.push(" * numbers your screens compute (prices in force, totals) to derived resources.");
  const renamed = plans.filter((p) => p.include && (p.name !== p.table.name || p.fields.some((f) => f.include && f.name !== f.column.name)));
  if (renamed.length) {
    out.push(" *");
    out.push(" * Names here are lower_snake_case. Your database spells some differently, so pass");
    out.push(" * these as `tables` where you call serveSqlQuery and serveSqlDistinct:");
    for (const p of renamed) out.push(` *   ${p.name}: ${tableSource(p).replaceAll("*/", "* /")},`);
  }
  out.push(" */");
  out.push("export default defineBisque({");
  out.push(`  app: ${q(opts.app)},`);
  out.push(`  version: "0.1.0",`);
  out.push("  glossary: {");
  out.push('    // TODO(review): business words users will type, e.g. sales: "Value of delivered orders, excl. VAT"');
  out.push("  },");
  out.push("  resources: {");
  const names = new Map(plans.map((p) => [p.table.name, p.name]));
  for (const p of plans) {
    if (!p.include) {
      out.push(`    // ${p.name}: excluded (${p.reason})`);
      continue;
    }
    out.push(`    ${key(p.name)}: {`);
    if (p.table.comment) out.push(`      describe: ${q(p.table.comment)},`);
    for (const w of p.warnings) out.push(`      // ⚠ ${w}`);
    out.push("      fields: {");
    for (const f of p.fields) {
      const c = f.column;
      if (!f.include) {
        out.push(`        // ${f.name}: excluded (${f.reason})`);
        continue;
      }
      let expr = c.references && p.refs.includes(f.name) ? `ref(${q(names.get(c.references) ?? c.references)})` : zodFor(c);
      if (c.nullable && !c.primaryKey) expr += ".nullable()";
      if (c.comment) expr += `.describe(${q(c.comment)})`;
      const warn = f.warnings.length ? ` // ⚠ ${f.warnings.join("; ")}` : !c.comment && !c.references && c.name !== "id" ? " // TODO(review): describe" : "";
      out.push(`        ${key(f.name)}: ${expr},${warn}`);
    }
    out.push("      },");
    out.push("    },");
  }
  out.push("  },");
  out.push("  intents: {");
  out.push("    // Writes go here, one per host function (see agents.md, step S4).");
  out.push("  },");
  out.push("  slots: {");
  out.push("    // TODO: name the places on your pages where views may appear.");
  out.push(`    "home.main": { accepts: ["spec"], size: "wide", label: "on the home page" },`);
  out.push("  },");
  out.push(`  theme: { accent: "color", surface: "color", ink: "color", radius: "length", font: ["sans", "mono"] },`);
  out.push("});");
  out.push("");
  return out.join("\n");
}
