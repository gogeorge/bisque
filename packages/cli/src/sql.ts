/**
 * A small parser for Supabase migrations (`supabase/migrations/*.sql`), enough
 * to draft a contract: tables, columns, types, nullability, foreign keys,
 * `check (x in (...))` enums and `comment on` descriptions. It replays the
 * migrations in order, so later `alter table` statements win. It is not a
 * SQL parser; anything it does not recognise is skipped, never guessed.
 */
export type SqlColumn = {
  name: string;
  sqlType: string;
  type: "string" | "number" | "boolean" | "date" | "datetime" | "json" | "array";
  nullable: boolean;
  primaryKey: boolean;
  references?: string;
  enum?: string[];
  comment?: string;
  hasDefault: boolean;
};

export type SqlTable = { name: string; schema: string; columns: SqlColumn[]; comment?: string };

export function mapType(sqlType: string): SqlColumn["type"] {
  const t = sqlType.toLowerCase().trim();
  if (t.endsWith("[]")) return "array";
  if (/^(int|integer|bigint|smallint|serial|bigserial|numeric|decimal|real|double|float)/.test(t)) return "number";
  if (/^bool/.test(t)) return "boolean";
  if (/^date$/.test(t)) return "date";
  if (/^(timestamp|timestamptz|time)/.test(t)) return "datetime";
  if (/^jsonb?$/.test(t)) return "json";
  return "string";
}

function stripComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

/** Splits on semicolons outside quotes, parentheses and dollar-quoted bodies. */
export function statements(sql: string): string[] {
  const out: string[] = [];
  let cur = "",
    depth = 0,
    quote: string | null = null,
    dollar: string | null = null;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (dollar) {
      if (sql.startsWith(dollar, i)) {
        cur += dollar;
        i += dollar.length - 1;
        dollar = null;
        continue;
      }
      cur += ch;
      continue;
    }
    if (quote) {
      cur += ch;
      if (ch === quote && sql[i + 1] === quote) {
        cur += sql[++i];
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    const m = /^\$[A-Za-z_]*\$/.exec(sql.slice(i, i + 40));
    if (m) {
      dollar = m[0];
      cur += dollar;
      i += dollar.length - 1;
      continue;
    }
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === ";" && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Splits a column list on commas at depth 0. */
function splitTop(s: string): string[] {
  const out: string[] = [];
  let cur = "",
    depth = 0,
    quote = false;
  for (const ch of s) {
    if (ch === "'") quote = !quote;
    if (!quote && ch === "(") depth++;
    if (!quote && ch === ")") depth--;
    if (!quote && ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const ident = (s: string) => s.replace(/"/g, "").trim();
const tableName = (q: string) => {
  const parts = ident(q).split(".");
  return parts.length > 1 ? { schema: parts[0], name: parts[1] } : { schema: "public", name: parts[0] };
};

function parseEnum(check: string, col: string): string[] | undefined {
  const re = new RegExp(`\\b${col}\\b\\s+in\\s*\\(([^)]*)\\)`, "i");
  const m = re.exec(check);
  if (!m) return undefined;
  const vals = [...m[1].matchAll(/'((?:[^']|'')*)'/g)].map((x) => x[1].replace(/''/g, "'"));
  return vals.length ? vals : undefined;
}

const CONSTRAINT_START = /^(constraint|primary\s+key|foreign\s+key|unique|check|exclude)\b/i;

function parseColumn(def: string): SqlColumn | null {
  if (CONSTRAINT_START.test(def)) return null;
  const m = /^("?[A-Za-z_][\w]*"?)\s+(.+)$/s.exec(def);
  if (!m) return null;
  const name = ident(m[1]);
  const rest = m[2];
  const typeM = /^([A-Za-z_][\w ]*?(?:\([^)]*\))?(?:\[\])?)(?=\s+(?:not|null|primary|references|default|check|unique|generated|constraint|collate)\b|\s*$)/i.exec(rest);
  const sqlType = (typeM?.[1] ?? rest.split(/\s+/)[0]).trim();
  const ref = /\breferences\s+("?[\w.]+"?)/i.exec(rest);
  const checkM = /\bcheck\s*\(([\s\S]*)\)/i.exec(rest);
  const primaryKey = /\bprimary\s+key\b/i.test(rest);
  return {
    name,
    sqlType,
    type: mapType(sqlType),
    nullable: !/\bnot\s+null\b/i.test(rest) && !primaryKey,
    primaryKey,
    references: ref ? tableName(ref[1]).name : undefined,
    enum: checkM ? parseEnum(checkM[1], name) : undefined,
    hasDefault: /\bdefault\b/i.test(rest),
  };
}

export function parseMigrations(files: { name: string; sql: string }[]): SqlTable[] {
  const tables = new Map<string, SqlTable>();
  const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name));
  for (const f of sorted) {
    for (const raw of statements(stripComments(f.sql))) {
      const st = raw.replace(/\s+/g, " ").trim();
      let m: RegExpExecArray | null;
      if ((m = /^create table (?:if not exists )?("?[\w.]+"?) \((.*)\)(?: [^)]*)?$/is.exec(st))) {
        const { schema, name } = tableName(m[1]);
        const t: SqlTable = { name, schema, columns: [] };
        for (const def of splitTop(m[2])) {
          const col = parseColumn(def);
          if (col) {
            t.columns.push(col);
            continue;
          }
          applyConstraint(t, def);
        }
        tables.set(name, t);
        continue;
      }
      if ((m = /^drop table (?:if exists )?("?[\w.]+"?)/i.exec(st))) {
        tables.delete(tableName(m[1]).name);
        continue;
      }
      if ((m = /^alter table (?:only )?(?:if exists )?("?[\w.]+"?) (.*)$/is.exec(st))) {
        const t = tables.get(tableName(m[1]).name);
        if (!t) continue;
        for (const action of splitTop(m[2])) alterTable(t, action);
        continue;
      }
      if ((m = /^comment on column ("?[\w.]+"?) is '((?:[^']|'')*)'$/is.exec(st))) {
        const parts = ident(m[1]).split(".");
        const [tn, cn] = parts.slice(-2);
        const col = tables.get(tn)?.columns.find((c) => c.name === cn);
        if (col) col.comment = m[2].replace(/''/g, "'");
        continue;
      }
      if ((m = /^comment on table ("?[\w.]+"?) is '((?:[^']|'')*)'$/is.exec(st))) {
        const t = tables.get(tableName(m[1]).name);
        if (t) t.comment = m[2].replace(/''/g, "'");
      }
    }
  }
  return [...tables.values()];
}

function applyConstraint(t: SqlTable, def: string) {
  const fk = /foreign key \(([^)]+)\) references ("?[\w.]+"?)/i.exec(def);
  if (fk) {
    const col = t.columns.find((c) => c.name === ident(fk[1]));
    if (col) col.references = tableName(fk[2]).name;
    return;
  }
  const pk = /primary key \(([^)]+)\)/i.exec(def);
  if (pk)
    for (const n of pk[1].split(",").map(ident)) {
      const c = t.columns.find((x) => x.name === n);
      if (c) {
        c.primaryKey = true;
        c.nullable = false;
      }
    }
  const check = /check \(([\s\S]*)\)/i.exec(def);
  if (check) for (const c of t.columns) c.enum = parseEnum(check[1], c.name) ?? c.enum;
}

function alterTable(t: SqlTable, action: string) {
  let m: RegExpExecArray | null;
  if ((m = /^add column (?:if not exists )?(.*)$/is.exec(action))) {
    const col = parseColumn(m[1]);
    if (col) {
      t.columns = t.columns.filter((c) => c.name !== col.name);
      t.columns.push(col);
    }
    return;
  }
  if ((m = /^drop column (?:if exists )?("?\w+"?)/i.exec(action))) {
    t.columns = t.columns.filter((c) => c.name !== ident(m![1]));
    return;
  }
  if ((m = /^rename column ("?\w+"?) to ("?\w+"?)/i.exec(action))) {
    const c = t.columns.find((x) => x.name === ident(m![1]));
    if (c) c.name = ident(m[2]);
    return;
  }
  if ((m = /^alter column ("?\w+"?) (set|drop) not null/i.exec(action))) {
    const c = t.columns.find((x) => x.name === ident(m![1]));
    if (c) c.nullable = m[2].toLowerCase() === "drop";
    return;
  }
  if ((m = /^alter column ("?\w+"?) (?:set data )?type ([\w ()[\]]+?)(?: using .*)?$/is.exec(action))) {
    const c = t.columns.find((x) => x.name === ident(m![1]));
    if (c) {
      c.sqlType = m[2].trim();
      c.type = mapType(c.sqlType);
    }
    return;
  }
  if ((m = /^add (?:constraint "?\w+"? )?(.*)$/is.exec(action))) applyConstraint(t, m[1]);
}
