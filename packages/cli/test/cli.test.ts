import { afterAll, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createConductorApp, memoryRegistry, memoryUsage, ScriptedProvider } from "@bisque/conductor";
import { sankeyDraft } from "../../../examples/4caster-fixture/src";
import { artifactsScoping, check, init, initPlan, introspect, loadConfig, parseMigrations, push, review, statements } from "../src";
import { artifactsMigration, artifactsUpgradeMigration, templatesMigration } from "../src/templates";

const here = dirname(fileURLToPath(import.meta.url));
const TMP = join(here, "../.tmp");
const FIXTURE_CONFIG = resolve(here, "../../../examples/4caster-fixture/bisque.config.ts");
let seq = 0;

function project(files: Record<string, string>): string {
  const dir = join(TMP, `p${process.pid}_${++seq}`);
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), c);
  }
  return dir;
}
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const MIGRATION_1 = `
-- schema
create extension if not exists pgcrypto;
create or replace function public.touch() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  email text not null,
  locale text not null default 'en' check (locale in ('en', 'ro'))
);
create table public.key_accounts (id uuid primary key default gen_random_uuid(), code text not null unique, name text not null, updated_by uuid);
create table public.products (
  id uuid primary key default gen_random_uuid(),
  sku text not null unique,
  name text not null,
  brand text,
  pieces_per_box int not null default 1 check (pieces_per_box > 0)
);
create table public.order_lines (
  id uuid primary key,
  product_id uuid not null references public.products(id),
  key_account_id uuid references public.key_accounts on delete restrict,
  month text not null,
  qty_pieces int not null,
  import_id uuid,
  constraint ol_import foreign key (import_id) references public.imports (id)
);
create table public.prices (
  id uuid primary key, product_id uuid not null references products, kind text not null check (kind in ('acquisition', 'sell')),
  valid_from date not null, price numeric(12, 2) not null
);
create table public.imports (id uuid primary key, storage_path text, created_at timestamptz not null default now());
create table public.audit_log (id bigserial primary key, table_name text not null, row jsonb);
comment on column public.order_lines.qty_pieces is 'pieces, not boxes';
`;
const MIGRATION_2 = `
alter table public.products add column lead_time_days int not null default 14;
alter table public.order_lines rename column month to delivery_month;
alter table public.products drop column sku;
`;

describe("introspect --from supabase (S2)", () => {
  it("splits statements around dollar-quoted bodies", () => {
    expect(statements("create function f() as $$ begin a; b; end $$; select 1;")).toHaveLength(2);
  });

  it("replays migrations: tables, refs, enums, comments, alters", () => {
    const t = parseMigrations([
      { name: "2_b.sql", sql: MIGRATION_2 },
      { name: "1_a.sql", sql: MIGRATION_1 },
    ]);
    const ol = t.find((x) => x.name === "order_lines")!;
    expect(ol.columns.map((c) => c.name)).toEqual(["id", "product_id", "key_account_id", "delivery_month", "qty_pieces", "import_id"]);
    expect(ol.columns.find((c) => c.name === "import_id")!.references).toBe("imports");
    expect(ol.columns.find((c) => c.name === "key_account_id")).toMatchObject({ references: "key_accounts", nullable: true });
    expect(ol.columns.find((c) => c.name === "qty_pieces")).toMatchObject({ type: "number", nullable: false, comment: "pieces, not boxes" });
    expect(t.find((x) => x.name === "prices")!.columns.find((c) => c.name === "kind")!.enum).toEqual(["acquisition", "sell"]);
    const products = t.find((x) => x.name === "products")!;
    expect(products.columns.map((c) => c.name)).toEqual(["id", "name", "brand", "pieces_per_box", "lead_time_days"]);
  });

  it("drafts a conservative contract and flags what needs a human", async () => {
    const root = project({ "package.json": JSON.stringify({ name: "acme" }), "supabase/migrations/1_a.sql": MIGRATION_1, "supabase/migrations/2_b.sql": MIGRATION_2 });
    const r = introspect(root, { from: "supabase" });
    const text = r.out.join("\n");
    expect(r.code).toBe(0);
    expect(text).toMatch(/audit_log .*✗ excluded by default \(system table\)/);
    expect(text).toMatch(/profiles .*✗ excluded by default \(user accounts/);
    expect(text).toContain("'storage_path' looks internal: exclude?");
    expect(text).toContain("value depends on valid_from: consider a derived resource");
    expect(text).toContain("'delivery_month' format unknown");
    expect(text).toContain("'price' unit unknown");
    expect(text).not.toContain("'qty_pieces' unit unknown");
    expect(text).toMatch(/Contract quality score: \d+\/100/);

    const src = readFileSync(join(root, "bisque.config.ts"), "utf8");
    expect(src).toContain('product_id: ref("products")');
    expect(src).toContain('kind: z.enum(["acquisition","sell"])');
    expect(src).toContain("// storage_path: excluded (looks internal)");
    expect(src).not.toMatch(/^\s+updated_by:/m);
    // The draft is a valid contract as written.
    const l = await loadConfig(root);
    expect(l.manifest.resources.order_lines.fields.product_id.ref).toBe("products");
    expect(l.manifest.resources.audit_log).toBeUndefined();
    expect(Object.keys(l.manifest.resources.imports.fields)).toEqual(["id", "created_at"]);
  });
});

describe("init (S1)", () => {
  it("scaffolds a Next.js + Supabase host and emits an agent plan", () => {
    const root = project({
      "package.json": JSON.stringify({ name: "shop", dependencies: { next: "16.0.0", "@supabase/supabase-js": "2" } }),
      "src/app/page.tsx": "",
      "supabase/migrations/.keep": "",
    });
    const plan = JSON.parse(init(root, { agent: true }).out[0]);
    expect(plan.steps.map((s: { id: string }) => s.id)).toEqual(["install", "config", "token-route", "env", "artifacts-table", "templates-table", "csp", "next"]);
    const r = init(root);
    expect(r.out.join("\n")).toContain("Detected Next.js (App Router), Supabase");
    expect(existsSync(join(root, "src/bisque.config.ts"))).toBe(true);
    expect(readFileSync(join(root, "src/app/api/bisque/token/route.ts"), "utf8")).toContain("mintBisqueToken");
    expect(readFileSync(join(root, ".env.local"), "utf8")).toContain("BISQUE_SECRET_KEY=");
    // Idempotent: a second run does not duplicate keys.
    init(root);
    expect(readFileSync(join(root, ".env.local"), "utf8").match(/BISQUE_SECRET_KEY/g)).toHaveLength(1);
  });
});

const reexport = `export { default, fixtures } from ${JSON.stringify(FIXTURE_CONFIG)};\n`;

describe("review, check, push (S2b, S10)", () => {
  it("review shows the sheet; push refuses until it is signed; check passes once signed", async () => {
    const root = project({ "bisque.config.ts": reexport });
    const sheet = (await review(root)).out.join("\n");
    expect(sheet).toContain("(not yet signed)");
    expect(sheet).toContain("key_accounts.name (values: share)");
    expect(sheet).toMatch(/price\.set\s+confirm\s+ok/);
    expect(sheet).toMatch(/sales\.value_ron\s+fixture 2026-09 Σ [\d,.]+ = host screen ✓/);

    expect((await push(root, { dryRun: true })).code).toBe(1);
    expect((await check(root)).code).toBe(1);
    expect((await review(root, { sign: "dev@4caster" })).code).toBe(0);
    const c = await check(root, { writeLock: true });
    expect(c.out.join("\n")).toContain("✓ signed by dev@4caster");
    expect(c.code).toBe(0);
    expect(existsSync(join(root, ".bisque/contract.lock.json"))).toBe(true);
  });

  it("push sends names and schemas to the conductor with the signature", async () => {
    const root = project({ "bisque.config.ts": reexport });
    await review(root, { sign: "dev@4caster" });
    const app = createConductorApp({
      registry: memoryRegistry([{ app: "4caster", secretKey: "sk_test", allowedOrigins: [] }]),
      model: new ScriptedProvider(() => []),
      usage: memoryUsage(),
    });
    const sent: string[] = [];
    const r = await push(root, {
      url: "http://conductor.test",
      secret: "sk_test",
      fetch: (async (u: string, init: RequestInit) => {
        sent.push(String(init.body));
        return app.request(u, init);
      }) as never,
    });
    expect(r.out.join("\n")).toContain("✓ Pushed 4caster@1.4.0 (signed by dev@4caster)");
    expect(r.code).toBe(0);
    // Names and schemas only: no fixture row reached the wire.
    expect(sent[0]).not.toMatch(/Clearance|value_ron":\s*\d/);
  });

  it("H5c: seeded agent mistakes are caught before deploy", async () => {
    const root = project({
      "bisque.config.ts": `import { defineBisque, z } from "@bisque/contract";
import base, { fixtures as f } from ${JSON.stringify(FIXTURE_CONFIG)};
export default defineBisque({
  ...base,
  intents: { ...base.intents, "price.set": { ...base.intents["price.set"], policy: "silent" } },
});
// An agent re-derived sales as qty × list price: the fixture total no longer matches the screen.
export const fixtures = { derived: f.derived.map((d) => ({ ...d, expected: () => 1 })) };
`,
    });
    const sheet = await review(root, { sign: "dev@4caster" });
    expect(sheet.code).toBe(1);
    const text = sheet.out.join("\n");
    expect(text).toContain("✗ writes money: needs confirm");
    expect(text).toMatch(/≠ host screen 1\.00/);
    expect(text).toContain("cannot sign");
    const c = await check(root);
    expect(c.code).toBe(1);
    expect(c.out.join("\n")).toContain("price.set writes money: needs confirm");
  });

  it("check reports contract diffs, migrates renames and lists artifacts that would break (Listing 8)", async () => {
    const root = project({ "bisque.config.ts": reexport });
    await review(root, { sign: "dev@4caster" });
    expect((await check(root, { writeLock: true })).code).toBe(0);

    const art = (id: string, draft: unknown) => ({
      id,
      rev: 1,
      tenant: "stv",
      owner: "ana",
      ownerName: "ana@",
      visibility: "workspace",
      status: "live",
      draft,
      contractVersion: "1.4.0",
      format: 1,
      createdAt: "",
      updatedAt: "",
      updatedBy: "ana",
    });
    const byBrand = {
      kind: "spec",
      body: { component: "table", title: { en: "Sales by brand" }, data: { scan: "products", select: ["brand"], limit: 50 }, encode: { columns: [{ field: "brand" }] } },
      manifest: { reads: ["products"], acts: [] },
      placement: { slot: "month.below-table" },
    };
    const lots = {
      kind: "spec",
      body: {
        component: "table",
        title: { en: "Lots" },
        data: { scan: "stock_lots", select: ["qty_pieces", "expiry_date"], orderBy: [["qty_pieces", "desc"]], limit: 50 },
        encode: { columns: [{ field: "qty_pieces" }] },
      },
      manifest: { reads: ["stock_lots"], acts: [] },
      placement: { slot: "month.below-table" },
    };
    writeFileSync(join(root, "artifacts.json"), JSON.stringify([art("a_9Lx", byBrand), art("a_lots", lots), art("a_sankey", sankeyDraft)]));
    writeFileSync(
      join(root, "bisque.config.ts"),
      `import { defineBisque, z } from "@bisque/contract";
import base, { fixtures as f } from ${JSON.stringify(FIXTURE_CONFIG)};
const { brand, ...products } = base.resources.products.fields;
const { qty_pieces, ...lots } = base.resources.stock_lots.fields;
export default defineBisque({
  ...base,
  version: "2.0.0",
  resources: {
    ...base.resources,
    products: { ...base.resources.products, fields: products },
    stock_lots: { ...base.resources.stock_lots, fields: { ...lots, quantity: z.number().meta({ renamedFrom: "qty_pieces", label: "pieces" }) } },
  },
});
export const fixtures = f;
`,
    );
    const c = await check(root, { artifacts: "artifacts.json" });
    const text = c.out.join("\n");
    expect(text).toContain("contract 1.4.0 -> 2.0.0");
    expect(text).toContain("stock_lots.qty_pieces renamed to quantity (renamedFrom hint found)");
    expect(text).toContain("- products.brand removed");
    expect(text).toContain("artifacts 3 checked, 1 auto-migrated (renamedFrom), 1 will break");
    expect(text).toContain('a_9Lx "Sales by brand" (workspace, owner ana@)');
    expect(c.code).toBe(1);
    // A new contract needs a new signature, even when nothing breaks.
    expect(text).toContain("review sheet not signed for this contract");
    await review(root, { sign: "dev@4caster" });
    expect((await check(root, { artifacts: "artifacts.json", acceptBreaking: true })).code).toBe(0);
  });
});

describe("artifacts migration", () => {
  const sql = artifactsMigration();
  const policy = (name: string) => sql.slice(sql.indexOf(`create policy bisque_artifacts_${name}`)).split(";")[0];

  it("scopes every policy to the user's tenant", () => {
    for (const p of ["read", "insert", "update"]) expect(policy(p)).toContain("tenant = public.bisque_artifacts_tenant()");
    expect(policy("update")).toMatch(/with check \(tenant = /);
  });

  it("defaults the tenant to one per user when the JWT names none", () => {
    expect(sql).toContain("coalesce(auth.jwt() -> 'app_metadata' ->> 'tenant', auth.uid()::text)");
  });

  it("lets an update change only status, the head flag, hidden_by and the stamp; others only themselves in hidden_by", () => {
    const guard = sql.slice(sql.indexOf("_guard() returns trigger"), sql.indexOf("create trigger"));
    expect(guard).toContain("array['status', 'is_head', 'hidden_by', 'updated_at', 'updated_by']");
    expect(guard).toContain("cannot become the head again");
    expect(guard).toMatch(/where u <> me[\s\S]*where u <> me/);
  });
});

describe("upgrading an unscoped artifacts table", () => {
  const OLD = `create table if not exists public.bisque_artifacts (id text);\ncreate policy bisque_artifacts_read on public.bisque_artifacts for select to authenticated using (owner = auth.uid()::text or visibility = 'workspace');\n`;
  const project = (migrations: Record<string, string>) => {
    const root = join(TMP, `up-${Math.random().toString(36).slice(2)}`);
    mkdirSync(join(root, "supabase/migrations"), { recursive: true });
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "host", dependencies: { next: "15", "@supabase/supabase-js": "2" } }));
    for (const [f, sql] of Object.entries(migrations)) writeFileSync(join(root, "supabase/migrations", f), sql);
    return root;
  };

  it("tells apart no table, an unscoped one and a scoped one", () => {
    expect(artifactsScoping(project({}))).toBe("none");
    expect(artifactsScoping(project({ "1_bisque_artifacts.sql": OLD }))).toBe("unscoped");
    expect(artifactsScoping(project({ "1_bisque_artifacts.sql": OLD, "2_bisque_artifacts_tenant.sql": artifactsUpgradeMigration() }))).toBe("scoped");
    expect(artifactsScoping(project({ "1_bisque_artifacts.sql": artifactsMigration() }))).toBe("scoped");
  });

  it("init writes the upgrade once, and it replaces every policy idempotently", () => {
    const root = project({ "1_bisque_artifacts.sql": OLD });
    const plan = initPlan(root);
    const step = plan.steps.find((s) => s.id === "artifacts-tenant");
    expect(step?.path).toMatch(/_bisque_artifacts_tenant\.sql$/);
    expect(plan.steps.some((s) => s.id === "artifacts-table")).toBe(false);
    const sql = artifactsUpgradeMigration();
    for (const p of ["read", "insert", "update"]) expect(sql).toContain(`drop policy if exists bisque_artifacts_${p} on public.bisque_artifacts;`);
    expect(sql).toContain("drop trigger if exists bisque_artifacts_guard");
    expect(sql).toContain("tenant = public.bisque_artifacts_tenant()");
    expect(sql).not.toContain("create table");
  });
});

describe("templates migration", () => {
  const sql = templatesMigration();

  it("scopes every policy to the tenant and has no delete policy", () => {
    for (const p of ["read", "insert", "update"])
      expect(sql.slice(sql.indexOf(`create policy bisque_templates_${p}`)).split(";")[0]).toContain("tenant = public.bisque_artifacts_tenant()");
    expect(sql).not.toMatch(/for delete/);
  });

  it("is written after the artifacts table, whose tenant function it uses, and only once", () => {
    const root = join(TMP, `tpl-${Math.random().toString(36).slice(2)}`);
    mkdirSync(join(root, "supabase/migrations"), { recursive: true });
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "host", dependencies: { "@supabase/supabase-js": "2" } }));
    const paths = initPlan(root)
      .steps.filter((s) => s.path?.startsWith("supabase/"))
      .map((s) => s.path!);
    expect(paths.map((p) => p.replace(/^.*\d_/, ""))).toEqual(["bisque_artifacts.sql", "bisque_templates.sql"]);
    expect([...paths].sort()).toEqual(paths);
    writeFileSync(join(root, "supabase/migrations/1_bisque_templates.sql"), sql);
    expect(initPlan(root).steps.some((s) => s.id === "templates-table")).toBe(false);
  });
});
