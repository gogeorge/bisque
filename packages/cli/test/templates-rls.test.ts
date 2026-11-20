import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";
import { artifactsMigration, templatesMigration } from "../src/templates";

/**
 * The templates migration's policies and guard, run in a real Postgres with
 * a stand-in for Supabase's auth schema. Needs `psql` and BISQUE_PG_URL (a
 * role that may create databases); skipped without them. CI starts one.
 */
const URL = process.env.BISQUE_PG_URL;
const DB = "bisque_rls_test";

const psql = (url: string, sql: string) => execFileSync("psql", [url, "-qtA", "-v", "ON_ERROR_STOP=1"], { input: sql, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
const dbUrl = () => {
  const u = new globalThis.URL(URL!);
  u.pathname = `/${DB}`;
  return u.toString();
};

const USERS = {
  ana: { sub: "00000000-0000-0000-0000-00000000000a", tenant: "stv", role: "member" },
  ion: { sub: "00000000-0000-0000-0000-00000000000b", tenant: "stv", role: "admin" },
  mihai: { sub: "00000000-0000-0000-0000-00000000000c", tenant: "stv", role: "member" },
  zoe: { sub: "00000000-0000-0000-0000-00000000000d", tenant: "other", role: "admin" },
} as const;
type Who = keyof typeof USERS;
const id = (w: Who) => USERS[w].sub;

/** Runs SQL as a signed-in user. Returns the rows' text, or the error's message. */
function as(who: Who, sql: string): { ok: boolean; out: string } {
  const u = USERS[who];
  const claims = JSON.stringify({ sub: u.sub, app_metadata: { tenant: u.tenant, role: u.role } });
  try {
    const out = psql(dbUrl(), `begin;\nset local role authenticated;\nselect set_config('request.jwt.claims', '${claims}', true) \\g /dev/null\n${sql};\ncommit;\n`);
    return { ok: true, out: out.trim() };
  } catch (e) {
    return { ok: false, out: String((e as { stderr?: string }).stderr ?? e) };
  }
}

const T = `'{"format":1,"kind":"template","app":"x","contractVersion":"1","draft":{}}'`;
const insert = (tid: string, who: Who, status: string, extra: { reviewedBy?: Who; tenant?: string; submittedBy?: Who } = {}) =>
  `insert into bisque_templates (id, tenant, template, slot, status, submitted_by, reviewed_by) values ('${tid}', '${extra.tenant ?? "stv"}', ${T}, 's', '${status}', '${id(extra.submittedBy ?? who)}', ${extra.reviewedBy ? `'${id(extra.reviewedBy)}'` : "null"}) returning id`;
const move = (tid: string, from: string, to: string, by: Who, more = "") =>
  `update bisque_templates set status = '${to}', reviewed_by = '${id(by)}'${more} where id = '${tid}' and status = '${from}' returning id`;
const visible = (who: Who) => as(who, "select coalesce(string_agg(id || ':' || status, ' ' order by id), '') from bisque_templates").out;

describe.skipIf(!URL)("templates migration in Postgres", () => {
  beforeAll(() => {
    psql(URL!, `drop database if exists ${DB};\ncreate database ${DB};`);
    psql(
      dbUrl(),
      `do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
create schema auth;
create function auth.jwt() returns jsonb language sql stable as $f$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $f$;
create function auth.uid() returns uuid language sql stable as $f$ select (auth.jwt() ->> 'sub')::uuid $f$;
grant usage on schema auth, public to authenticated;
${artifactsMigration()}
${templatesMigration()}
grant select, insert, update, delete on all tables in schema public to authenticated;`,
    );
  });

  it("takes a member's request, an admin's direct publish, and nothing else", () => {
    expect(as("ana", insert("t1", "ana", "pending")).ok).toBe(true);
    expect(as("ana", insert("x1", "ana", "published")).ok).toBe(false);
    expect(as("ana", insert("x2", "ana", "pending", { reviewedBy: "ana" })).ok).toBe(false);
    expect(as("ana", insert("x3", "ana", "pending", { submittedBy: "mihai" })).ok).toBe(false);
    expect(as("ana", insert("x4", "ana", "pending", { tenant: "other" })).ok).toBe(false);
    expect(as("ion", insert("t2", "ion", "published", { reviewedBy: "ion" })).ok).toBe(true);
  });

  it("shows published ones to the workspace, requests to their author and the admins, nothing to another tenant", () => {
    expect(visible("ana")).toBe("t1:pending t2:published");
    expect(visible("mihai")).toBe("t2:published");
    expect(visible("ion")).toBe("t1:pending t2:published");
    expect(visible("zoe")).toBe("");
  });

  it("lets only an admin decide, once, stamped with their own name, without touching the content", () => {
    expect(as("mihai", move("t1", "pending", "published", "mihai")).out).toBe("");
    expect(as("ana", move("t1", "pending", "published", "ana")).out).toMatch(/cannot go from pending to published/);
    expect(as("ion", move("t1", "pending", "published", "ana")).out).toMatch(/stamped with who made it/);
    expect(as("ion", move("t1", "pending", "published", "ion", ", reason = 'x'")).out).toMatch(/only a rejection carries a reason/);
    expect(as("ion", move("t1", "pending", "published", "ion", ", template = '{}'::jsonb")).out).toMatch(/never changes after it is sent/);
    expect(as("zoe", move("t1", "pending", "published", "zoe")).out).toBe("");
    expect(as("ion", move("t1", "pending", "published", "ion")).out).toBe("t1");
    // The second decision finds nothing in the state it expected: the store's compare-and-set.
    expect(as("ion", move("t1", "pending", "rejected", "ion")).out).toBe("");
    expect(visible("mihai")).toBe("t1:published t2:published");
  });

  it("lets the author withdraw and an admin unpublish; withdrawn and rejected are final", () => {
    expect(as("mihai", move("t1", "published", "withdrawn", "mihai")).out).toBe("");
    expect(as("ana", move("t1", "published", "pending", "ana")).out).toMatch(/cannot go from published to pending/);
    expect(as("ana", move("t1", "published", "withdrawn", "ana")).out).toBe("t1");
    expect(as("ion", move("t1", "withdrawn", "published", "ion")).out).toMatch(/cannot go from withdrawn to published/);
    expect(as("ion", move("t2", "published", "withdrawn", "ion")).out).toBe("t2");

    expect(as("ana", insert("t3", "ana", "pending")).ok).toBe(true);
    expect(as("ion", move("t3", "pending", "rejected", "ion", ", reason = 'too broad'")).out).toBe("t3");
    expect(as("ana", "select status || ' / ' || reason from bisque_templates where id = 't3'").out).toBe("rejected / too broad");
    expect(as("ana", move("t3", "rejected", "withdrawn", "ana", ", reason = null")).out).toMatch(/cannot go from rejected to withdrawn/);
  });

  it("never deletes a template", () => {
    expect(as("ion", "delete from bisque_templates where id = 't3' returning id").out).toBe("");
    expect(as("ana", "select count(*) from bisque_templates where id = 't3'").out).toBe("1");
  });
});
