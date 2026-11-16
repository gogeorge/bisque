import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { ENV, PRODUCT, runtimeOrigin } from "@bisque/core";
import { breakingChanges, contractDiff, describeChange, type ContractManifest } from "@bisque/contract";
import { localize, migrateDraft, validateDraft, type Artifact } from "@bisque/spec";
import { files, loadConfig, readIntrospected, readJson, readLock, readReview, writeIntrospected, writeLock, writeReview } from "./config";
import { emitContract, formatIntrospection, planTables, scorePlans } from "./introspect";
import { buildReview, contractQuality, formatReview, runDerivedChecks, signReview, unacknowledged } from "./review";
import { parseMigrations } from "./sql";
import { artifactsMigration, artifactsUpgradeMigration, cspSnippet, tokenRoute, configStub, templatesMigration, TENANT_MARKER } from "./templates";

export type Result = { code: number; out: string[] };

/**
 * Whether the project's Supabase migrations create the artifacts table, and
 * whether one of them scopes it to the tenant (the policies before 0.3 did not).
 */
export function artifactsScoping(root: string): "none" | "scoped" | "unscoped" {
  const dir = join(root, "supabase/migrations");
  if (!existsSync(dir)) return "none";
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql"));
  const texts = files.map((f) => readFileSync(join(dir, f), "utf8"));
  if (!texts.some((x) => x.includes(`create table if not exists public.${PRODUCT.artifactsTable}`))) return "none";
  return texts.some((x) => x.includes(TENANT_MARKER)) ? "scoped" : "unscoped";
}
/** Whether a migration already creates the templates table. */
export function hasTemplatesTable(root: string): boolean {
  const dir = join(root, "supabase/migrations");
  if (!existsSync(dir)) return false;
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .some((f) => readFileSync(join(dir, f), "utf8").includes(`create table if not exists public.${PRODUCT.templatesTable}`));
}
const ok = (out: string[]): Result => ({ code: 0, out });
const fail = (out: string[]): Result => ({ code: 1, out });

// ── init ──────────────────────────────────────────────────────────────────

type Detected = { next: boolean; appDir: string | null; srcDir: boolean; typescript: boolean; supabase: boolean; name: string };

export function detect(root: string): Detected {
  const pkg = readJson<{ name?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> }>(join(root, "package.json")) ?? {};
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const appDir = ["src/app", "app"].find((d) => existsSync(join(root, d))) ?? null;
  return {
    next: !!deps.next,
    appDir,
    srcDir: existsSync(join(root, "src")),
    typescript: !!deps.typescript || existsSync(join(root, "tsconfig.json")),
    supabase: existsSync(join(root, "supabase")) || !!deps["@supabase/supabase-js"],
    name: (pkg.name ?? basename(root)).replace(/^@[^/]+\//, ""),
  };
}

type Step = { id: string; action: "write" | "append-env" | "run" | "manual"; path?: string; content?: string; command?: string; note: string };

/** What init would do, as data: printed for people, emitted as JSON for agents (`--agent`, §7.7). */
export function initPlan(root: string): { detected: Detected; steps: Step[] } {
  const d = detect(root);
  const steps: Step[] = [];
  const base = d.srcDir ? "src/" : "";
  const importFrom = d.next ? `${PRODUCT.scope}/next` : `${PRODUCT.scope}/contract`;
  const pkgs = [`${PRODUCT.scope}/react`, d.next ? `${PRODUCT.scope}/next` : `${PRODUCT.scope}/contract`];
  steps.push({ id: "install", action: "run", command: `npm install ${pkgs.join(" ")}`, note: "install the SDK" });
  const cfg = `${base}${PRODUCT.configFile}`;
  if (!existsSync(join(root, cfg))) steps.push({ id: "config", action: "write", path: cfg, content: configStub(d.name, importFrom), note: "stub: 0 resources" });
  if (d.next && d.appDir) {
    const route = `${d.appDir}/api/${PRODUCT.slug}/token/route.ts`;
    if (!existsSync(join(root, route)))
      steps.push({ id: "token-route", action: "write", path: route, content: tokenRoute(d.supabase), note: "mints a 15-minute session token server-side" });
  } else {
    steps.push({
      id: "token-route",
      action: "manual",
      note: `add a POST route that calls mintBisqueToken() from ${PRODUCT.scope}/next/server (or signToken from ${PRODUCT.scope}/core) with the signed-in user`,
    });
  }
  steps.push({
    id: "env",
    action: "append-env",
    path: d.next ? ".env.local" : ".env",
    content: `${ENV.publishableKey}=\n${ENV.secretKey}=\n`,
    note: "fill from the dashboard; the secret stays server-side",
  });
  if (d.supabase) {
    const dir = "supabase/migrations";
    const scoping = artifactsScoping(root);
    if (scoping === "unscoped")
      steps.push({
        id: "artifacts-tenant",
        action: "write",
        path: `${dir}/${stamp()}_${PRODUCT.artifactsTable}_tenant.sql`,
        content: artifactsUpgradeMigration(),
        note: "scopes the artifacts table to the tenant; earlier migrations let every tenant read shared artifacts",
      });
    if (scoping === "none")
      steps.push({
        id: "artifacts-table",
        action: "write",
        path: `${dir}/${stamp()}_${PRODUCT.artifactsTable}.sql`,
        content: artifactsMigration(),
        note: "artifact store in your own database (decision D1)",
      });
    if (!hasTemplatesTable(root))
      steps.push({
        id: "templates-table",
        action: "write",
        path: `${dir}/${stamp()}_${PRODUCT.templatesTable}.sql`,
        content: templatesMigration(),
        note: "workspace templates, reviewed by admins (optional: pass supabaseTemplateStore to the provider)",
      });
  }
  steps.push({ id: "csp", action: "manual", content: cspSnippet(d.name), note: `Add to your CSP: ${cspSnippet(d.name)}` });
  steps.push({ id: "next", action: "manual", command: `npx --no ${PRODUCT.cli} introspect --from supabase`, note: "draft the contract from your schema" });
  return { detected: d, steps };
}

function stamp(now = new Date()) {
  return now.toISOString().replace(/[-:T]/g, "").slice(0, 14);
}

export function init(root: string, opts: { agent?: boolean; dryRun?: boolean } = {}): Result {
  const plan = initPlan(root);
  if (opts.agent) return ok([JSON.stringify(plan, null, 2)]);
  const d = plan.detected;
  const out = [
    `✓ Detected ${[d.next ? `Next.js${d.appDir ? " (App Router)" : ""}` : "no Next.js", d.typescript ? "TypeScript" : null, d.supabase ? "Supabase" : null].filter(Boolean).join(", ")}`,
  ];
  for (const s of plan.steps) {
    if (s.action === "write" && s.path) {
      if (!opts.dryRun) {
        mkdirSync(dirname(join(root, s.path)), { recursive: true });
        writeFileSync(join(root, s.path), s.content!);
      }
      out.push(`✓ Wrote ${s.path.padEnd(34)}(${s.note})`);
    } else if (s.action === "append-env" && s.path) {
      const p = join(root, s.path);
      const cur = existsSync(p) ? readFileSync(p, "utf8") : "";
      const missing = s.content!.split("\n").filter((l) => l && !cur.includes(l.split("=")[0]));
      if (missing.length && !opts.dryRun) writeFileSync(p, `${cur}${cur && !cur.endsWith("\n") ? "\n" : ""}${missing.join("\n")}\n`);
      out.push(missing.length ? `✓ Added ${missing.map((l) => l.split("=")[0]).join(", ")} to ${s.path} (${s.note})` : `✓ ${s.path} already has the keys`);
    } else if (s.action === "run") out.push(`→ Run: ${s.command}`);
    else if (s.id === "next") out.push(`Next: ${s.command}`);
    else out.push(`! ${s.note}`);
  }
  return ok(out);
}

// ── introspect ────────────────────────────────────────────────────────────

export function introspect(root: string, opts: { from: string; out?: string; dryRun?: boolean; force?: boolean }): Result {
  if (opts.from !== "supabase") return fail([`--from ${opts.from} is not supported in v1 (supabase only)`]);
  const dir = join(root, "supabase/migrations");
  if (!existsSync(dir)) return fail([`no supabase/migrations in ${root}`]);
  const sqlFiles = readdirSync(dir).filter((f) => f.endsWith(".sql") && !f.includes(PRODUCT.artifactsTable) && !f.includes(PRODUCT.templatesTable));
  const tables = parseMigrations(sqlFiles.map((name) => ({ name, sql: readFileSync(join(dir, name), "utf8") })));
  const plans = planTables(tables);
  const score = scorePlans(plans);
  const out = formatIntrospection(plans, score).split("\n");
  const d = detect(root);
  const target = opts.out ?? `${d.srcDir ? "src/" : ""}${PRODUCT.configFile}`;
  const existing = existsSync(join(root, target)) ? readFileSync(join(root, target), "utf8") : "";
  const isStub = !existing || existing.includes("stub: 0 resources");
  if (!opts.dryRun) {
    if (isStub || opts.force) {
      writeFileSync(join(root, target), emitContract(plans, { app: d.name, importFrom: d.next ? `${PRODUCT.scope}/next` : `${PRODUCT.scope}/contract` }));
      out.push(`✓ Wrote ${target}`);
    } else {
      const draft = join(root, ".bisque/contract.draft.ts");
      mkdirSync(dirname(draft), { recursive: true });
      writeFileSync(draft, emitContract(plans, { app: d.name, importFrom: d.next ? `${PRODUCT.scope}/next` : `${PRODUCT.scope}/contract` }));
      out.push(`! ${target} already has a contract; wrote the draft to ${relative(root, draft)} (pass --force to overwrite)`);
    }
    writeIntrospected(root, {
      excluded: plans.filter((p) => !p.include).map((p) => ({ table: p.table.name, reason: p.reason ?? "" })),
      excludedFields: plans
        .filter((p) => p.include)
        .flatMap((p) => p.fields.filter((f) => !f.include && f.reason !== "audit column").map((f) => ({ table: p.table.name, field: f.column.name, reason: f.reason ?? "" }))),
    });
  }
  out.push(`Next: describe what the draft marks, then \`${PRODUCT.cli} review\``);
  return ok(out);
}

// ── review ────────────────────────────────────────────────────────────────

export async function review(root: string, opts: { sign?: string; config?: string; json?: boolean } = {}): Promise<Result> {
  const l = await loadConfig(root, opts.config);
  const items = await buildReview(l.manifest, { fixtures: l.fixtures, introspected: readIntrospected(root) ?? undefined });
  if (opts.json) return ok([JSON.stringify({ app: l.manifest.app, version: l.manifest.version, hash: l.hash, items }, null, 2)]);
  if (opts.sign !== undefined) {
    try {
      const r = signReview(l.manifest, l.hash, items, opts.sign);
      writeReview(root, r);
      return ok([formatReview(l.manifest, items, r, l.hash), `✓ Signed by ${r.signer}. Wrote ${PRODUCT.reviewFile}; commit it with the contract.`]);
    } catch (e) {
      return fail([formatReview(l.manifest, items, null, l.hash), `✗ ${(e as Error).message}`]);
    }
  }
  return ok([formatReview(l.manifest, items, readReview(root), l.hash)]);
}

// ── check ─────────────────────────────────────────────────────────────────

export type CheckOptions = { config?: string; artifacts?: string; acceptBreaking?: boolean; writeLock?: boolean; role?: string };

/**
 * Listing 8: the CI gate. Contract diff against the last pushed lock,
 * artifacts the change would break (after `renamedFrom` migration), intents
 * that write without confirm or take unbounded input, quality, derived
 * fixture totals, and whether the review sheet is signed for this contract.
 */
export async function check(root: string, opts: CheckOptions = {}): Promise<Result> {
  const l = await loadConfig(root, opts.config);
  const m = l.manifest;
  const out: string[] = [];
  const errors: string[] = [];
  const lock = readLock(root);
  const quality = contractQuality(m);

  // Contract diff.
  let renames: Record<string, Record<string, string>> = {};
  if (lock) {
    const diff = contractDiff(lock.manifest, m);
    renames = diff.renames;
    out.push(`contract ${lock.version} -> ${m.version}${lock.hash === l.hash ? " (unchanged)" : ""}`);
    if (lock.hash !== l.hash && lock.version === m.version) errors.push("the contract changed but its version did not");
    const breaking = breakingChanges(diff);
    if (breaking.length && semverMajor(lock.version) === semverMajor(m.version) && semverMajor(m.version) > 0)
      out.push(`  ! ${breaking.length} breaking change(s) without a major version bump`);
    for (const c of diff.changes) out.push(`  ${c.kind.endsWith("removed") ? "-" : c.kind.endsWith("added") ? "+" : "~"} ${describeChange(c)}`);
  } else {
    out.push(`contract ${m.version} (no lock yet: first push)`);
  }

  // Artifacts.
  if (opts.artifacts) {
    const list = readJson<Artifact[] | { artifacts: Artifact[] }>(join(root, opts.artifacts));
    const arts = (Array.isArray(list) ? list : (list?.artifacts ?? [])).filter((a) => a.status === "live" || a.status === "broken");
    let migrated = 0;
    const broken: { a: Artifact; why: string }[] = [];
    for (const a of arts) {
      const next = Object.keys(renames).length ? migrateDraft(a.draft, renames) : a.draft;
      if (next && JSON.stringify(next) !== JSON.stringify(a.draft)) migrated++;
      const v = validateDraft(next ?? a.draft, m, { role: (opts.role ?? "member") as never });
      if (!v.ok) broken.push({ a, why: v.problems[0]?.message ?? "invalid" });
    }
    out.push(`artifacts ${arts.length} checked${migrated ? `, ${migrated} auto-migrated (renamedFrom)` : ""}${broken.length ? `, ${broken.length} will break` : ", none break"}`);
    for (const { a, why } of broken.slice(0, 20))
      out.push(`      ${a.id} "${localize(a.draft.body.title, m.defaultLocale, m.defaultLocale)}" (${a.visibility}, owner ${a.ownerName ?? a.owner}): ${why}`);
    if (broken.length && !opts.acceptBreaking) errors.push(`${broken.length} artifact(s) would break. Add renamedFrom, keep the field, or pass --accept-breaking`);
  }

  // Intents, derived totals, review.
  const items = await buildReview(m, { fixtures: l.fixtures, introspected: readIntrospected(root) ?? undefined });
  const intentItems = items.filter((i) => i.section === "INTENTS");
  const loose = intentItems.filter((i) => i.note?.startsWith("unbounded"));
  const unconfirmed = intentItems.filter((i) => i.level === "blocking");
  const silent = intentItems.filter((i) => i.note === "writes without telling the user");
  out.push(
    `intents   ${loose.length ? `⚠ ${loose.map((i) => `${i.text.trim().split(/\s+/)[0]} ${i.note}`).join("; ")}` : "✓ all args bounded"}   ${unconfirmed.length ? `✗ ${unconfirmed.map((i) => `${i.text.trim().split(/\s+/)[0]}: ${i.note}`).join("; ")}` : "✓ money and destructive intents use confirm"}${silent.length ? `   ⚠ silent: ${silent.map((i) => i.text.trim().split(/\s+/)[0]).join(", ")}` : ""}`,
  );
  for (const u of unconfirmed) errors.push(`${u.text.trim().split(/\s+/)[0]} ${u.note}`);

  const derived = await runDerivedChecks(l.fixtures);
  const dq = lock?.quality != null ? ` (${quality.score - lock.quality >= 0 ? "+" : ""}${quality.score - lock.quality})` : "";
  const dtext = derived.map((c) =>
    c.ok
      ? `✓ derived '${c.resource}' ${c.label} matches (Σ ${c.actual.toLocaleString("en-US", { minimumFractionDigits: 2 })})`
      : `✗ derived '${c.resource}' ${c.label}: Σ ${c.actual} ≠ host ${c.expected}`,
  );
  const noFixture = Object.entries(m.resources)
    .filter(([r, d]) => d.derived && !derived.some((c) => c.resource === r))
    .map(([r]) => `⚠ derived '${r}' has no fixture check`);
  out.push(`quality   ${quality.score}/100${dq}   ${[...dtext, ...noFixture].join("   ")}`.trimEnd());
  for (const c of derived.filter((x) => !x.ok)) errors.push(`derived '${c.resource}' ${c.label} does not match the host screen`);

  if (artifactsScoping(root) === "unscoped") {
    out.push("artifacts ✗ the artifacts table is not scoped to the tenant");
    errors.push(`the ${PRODUCT.artifactsTable} policies let every tenant read shared artifacts; run \`${PRODUCT.cli} init\` to write the upgrade migration, then apply it`);
  }

  const signed = readReview(root);
  if (!signed || signed.contractHash !== l.hash)
    errors.push(`review sheet not signed for this contract (run \`${PRODUCT.cli} review\`, then \`${PRODUCT.cli} review --sign <you>\`)`);
  else {
    const open = unacknowledged(items, signed);
    out.push(`review    ✓ signed by ${signed.signer}${open.length ? `   ⚠ ${open.length} new risky item(s) since signing` : ""}`);
    if (open.length) errors.push("new risky items since the review was signed; review and sign again");
  }

  if (opts.writeLock && !errors.length) writeLock(root, { version: m.version, hash: l.hash, manifest: m, quality: quality.score });
  if (errors.length) {
    out.push(`exit 1: ${errors[0]}`);
    for (const e of errors.slice(1)) out.push(`        ${e}`);
    return fail(out);
  }
  out.push("✓ ok");
  return ok(out);
}

function semverMajor(v: string): number {
  return Number(v.split(".")[0]) || 0;
}

// ── push ──────────────────────────────────────────────────────────────────

export async function push(root: string, opts: { config?: string; url?: string; secret?: string; dryRun?: boolean; fetch?: typeof fetch } = {}): Promise<Result> {
  const l = await loadConfig(root, opts.config);
  const r = readReview(root);
  if (!r) return fail([`✗ ${PRODUCT.reviewFile} not found. Run \`${PRODUCT.cli} review\` and sign it; push refuses an unsigned contract (§7.7).`]);
  if (r.contractHash !== l.hash) return fail([`✗ the review was signed for a different contract (${r.version}, ${r.contractHash.slice(0, 12)}…). Review and sign again.`]);
  const blocking = (await buildReview(l.manifest, { fixtures: l.fixtures })).filter((i) => i.level === "blocking");
  if (blocking.length) return fail(blocking.map((b) => `✗ ${b.text.trim()} ${b.note}`));
  const body = { manifest: l.manifest as ContractManifest, review: { contractHash: r.contractHash, signer: r.signer, signedAt: r.signedAt } };
  const url = (opts.url ?? process.env[ENV.conductorUrl] ?? PRODUCT.conductorUrl).replace(/\/$/, "");
  if (opts.dryRun) return ok([`would push ${l.manifest.app}@${l.manifest.version} (${JSON.stringify(body).length} bytes, names and schemas only) to ${url}`]);
  // A conductor configured with a separate push key accepts only that one.
  const secret = opts.secret ?? process.env[ENV.pushKey] ?? process.env[ENV.secretKey];
  if (!secret) return fail([`✗ neither ${ENV.pushKey} nor ${ENV.secretKey} is set`]);
  const f = opts.fetch ?? fetch;
  const res = await f(`${url}/v1/apps/${encodeURIComponent(l.manifest.app)}/contracts`, {
    method: "POST",
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) return fail([`✗ conductor returned ${res.status}: ${await res.text()}`]);
  writeLock(root, { version: l.manifest.version, hash: l.hash, manifest: l.manifest, quality: contractQuality(l.manifest).score, pushedAt: new Date().toISOString() });
  return ok([`✓ Pushed ${l.manifest.app}@${l.manifest.version} (signed by ${r.signer})`, `✓ Wrote ${PRODUCT.lockFile}`]);
}

export { files, runtimeOrigin };
