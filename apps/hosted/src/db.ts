import type { Pool } from "pg";

export type Row = Record<string, unknown>;

/** The few things the service asks of Postgres, so tests can use PGlite. JSON values are passed as text and cast in the SQL. */
export interface Sql {
  query<T = Row>(text: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Sql {
  /** One transaction: committed when `run` returns, rolled back when it throws. */
  tx<T>(run: (sql: Sql) => Promise<T>): Promise<T>;
}

export function pgDb(pool: Pool): Db {
  return {
    query: async <T>(text: string, params?: unknown[]) => (await pool.query(text, params)).rows as T[],
    async tx(run) {
      const c = await pool.connect();
      try {
        await c.query("begin");
        const out = await run({ query: async <T>(text: string, params?: unknown[]) => (await c.query(text, params)).rows as T[] });
        await c.query("commit");
        c.release();
        return out;
      } catch (e) {
        // A connection that cannot roll back is not returned to the pool.
        const broken = await c.query("rollback").then(
          () => false,
          () => true,
        );
        c.release(broken);
        throw e;
      }
    },
  };
}

/**
 * JSON is stored as `json` where key order matters: a contract lists things in the
 * host's order, and a model conversation must be sent back exactly as it was.
 * Times are epoch milliseconds as double precision, which both drivers read as numbers.
 */
const MIGRATIONS = [
  `
  create table users (
    id text primary key,
    email text not null unique,
    name text not null,
    password_hash text not null,
    password_changed_at double precision,
    email_verified boolean not null default false,
    notifications json not null,
    weekly_sent text not null default '',
    created_at double precision not null
  );
  -- Every user owns one team, made with the account, and may be a member of others.
  create table teams (
    id text primary key,
    owner_id text not null unique references users(id) on delete cascade,
    name text not null,
    stripe_customer text unique,
    subscription text,
    subscription_status text,
    plan text,
    metered boolean not null default false,
    period_start double precision,
    period_end double precision,
    cancels_at double precision,
    meter_carry double precision not null default 0,
    created_at double precision not null
  );
  create table members (
    id text primary key,
    team_id text not null references teams(id) on delete cascade,
    user_id text not null references users(id) on delete cascade,
    role text not null check (role in ('admin', 'developer', 'viewer')),
    created_at double precision not null,
    unique (team_id, user_id)
  );
  create table sessions (
    hash text primary key,
    user_id text not null references users(id) on delete cascade,
    team_id text references teams(id) on delete set null,
    expires double precision not null
  );
  -- Links sent by email. Only a hash is kept, and each works once.
  create table links (
    hash text primary key,
    kind text not null check (kind in ('verify', 'reset', 'email')),
    user_id text not null references users(id) on delete cascade,
    email text not null,
    expires double precision not null
  );
  create table invites (
    id text primary key,
    hash text not null unique,
    team_id text not null references teams(id) on delete cascade,
    email text not null,
    name text not null,
    role text not null check (role in ('admin', 'developer', 'viewer')),
    created_at double precision not null,
    expires double precision not null,
    unique (team_id, email)
  );
  create table apps (
    id text primary key,
    team_id text not null references teams(id) on delete cascade,
    name text not null,
    origins jsonb not null,
    publishable_key text not null,
    secret_key text not null,
    done json not null default '[]',
    settings json not null,
    contract json,
    created_at double precision not null
  );
  create index apps_team on apps (team_id);
  create index apps_origins on apps using gin (origins);
  create table activity (
    n bigint generated always as identity primary key,
    app text not null references apps(id) on delete cascade,
    at double precision not null,
    who text not null,
    what text not null
  );
  create index activity_app on activity (app, n);
  create table contracts (
    app text not null references apps(id) on delete cascade,
    hash text not null,
    manifest json not null,
    review json not null,
    signed boolean not null,
    pushed_at double precision not null,
    pushed_by text not null,
    primary key (app, hash)
  );
  create table proposals (
    id text primary key,
    body json not null,
    expires double precision not null
  );
  create table counters (
    key text not null,
    bucket double precision not null,
    n double precision not null,
    expires double precision not null,
    primary key (key, bucket)
  );
  -- Not tied to the app, so deleting an app does not lose what it spent.
  create table usage (
    n bigint generated always as identity primary key,
    team_id text not null references teams(id) on delete cascade,
    app text not null,
    tenant text not null,
    at double precision not null,
    kind text not null,
    call_type text,
    model text,
    outcome text,
    tokens double precision not null default 0,
    cost_usd double precision,
    billable boolean not null default false,
    batch text
  );
  create index usage_team on usage (team_id, at);
  create index usage_unbatched on usage (team_id) where billable and batch is null;
  -- What has been, or is about to be, reported to the Stripe meter.
  create table meter_batches (
    id text primary key,
    team_id text not null references teams(id) on delete cascade,
    customer text not null,
    units double precision not null,
    at double precision not null,
    sent_at double precision
  );
  `,
];

/** Creates or updates the tables. Safe to run from several instances at once. */
export async function migrate(db: Db): Promise<void> {
  await db.tx(async (sql) => {
    await sql.query("select pg_advisory_xact_lock(714025)");
    await sql.query("create table if not exists bisque_schema (version int not null)");
    const at = (await sql.query<{ version: number }>("select version from bisque_schema"))[0]?.version ?? 0;
    for (const m of MIGRATIONS.slice(at)) for (const s of statements(m)) await sql.query(s);
    if (at === 0) await sql.query("insert into bisque_schema values ($1)", [MIGRATIONS.length]);
    else if (at < MIGRATIONS.length) await sql.query("update bisque_schema set version = $1", [MIGRATIONS.length]);
  });
}

const statements = (m: string) =>
  m
    .replace(/--.*$/gm, "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
