import { DEFAULT_MODEL, modelCost, type TokenClaims } from "@bisquejs/core";
import {
  ConductorError,
  type ContractRegistry,
  type Limiter,
  type ModelProvider,
  type OpenProposal,
  type ProposalStore,
  type StoredContract,
  type UsageSink,
} from "@bisquejs/conductor";
import type { AppSettings } from "@bisquejs/site/rules";
import type { Db, Sql } from "./db";
import { monthStart, type Plan, planOf, type TeamBilling } from "./plans";
import type { Vault } from "./secrets";

const MINUTE = 60_000;
const DAY = 86_400_000;
export const HASH = /^[0-9a-f]{64}$/;

export async function storeContract(sql: Sql, c: StoredContract, opts: { signed: boolean; by: string; at: number }) {
  await sql.query(
    `insert into contracts (app, hash, manifest, review, signed, pushed_at, pushed_by) values ($1, $2, $3::json, $4::json, $5, $6, $7)
     on conflict (app, hash) do update set manifest = excluded.manifest, review = excluded.review, signed = excluded.signed, pushed_at = excluded.pushed_at, pushed_by = excluded.pushed_by`,
    [c.manifest.app, c.hash, JSON.stringify(c.manifest), JSON.stringify(c.review), opts.signed, opts.at, opts.by],
  );
  await sql.query("insert into activity (app, at, who, what) values ($1, $2, $3, $4)", [c.manifest.app, opts.at, opts.by, `Pushed contract ${c.manifest.version}`]);
}

/** Apps and contracts from the database. Nothing is cached, so a rotated key or a deleted app stops working at once. */
export function dbRegistry(db: Db, vault: Vault, now: () => number): ContractRegistry {
  return {
    async app(id) {
      const [a] = await db.query<{ secret_key: string; origins: string[] }>("select secret_key, origins from apps where id = $1", [id]);
      return a && { app: id, secretKey: vault.open(a.secret_key, id), allowedOrigins: a.origins };
    },
    // Never listed: `allowsOrigin` answers the one question that would need it.
    apps: () => [],
    allowsOrigin: async (origin) => (await db.query("select 1 as ok from apps where origins @> to_jsonb($1::text) limit 1", [origin])).length > 0,
    async get(app, hash) {
      const [c] = await db.query<{ manifest: StoredContract["manifest"]; review: StoredContract["review"]; signed: boolean; pushed_at: number; settings: AppSettings }>(
        "select c.*, a.settings from contracts c join apps a on a.id = c.app where c.app = $1 and c.hash = $2",
        [app, hash],
      );
      if (!c) return undefined;
      // An app can be moved to production after an unsigned contract was pushed.
      if (!c.signed && c.settings.requireSignature) throw new ConductorError(409, `this version of the ${app} contract is not signed; sign its review and push it again`);
      return { manifest: c.manifest, hash, review: c.review, pushedAt: new Date(c.pushed_at).toISOString() };
    },
    // Reached by `bisque push`, which the conductor accepts only with a review signed for this hash.
    put: (c) => db.tx((sql) => storeContract(sql, c, { signed: true, by: `${c.review.signer} (bisque push)`.slice(0, 120), at: now() })),
  };
}

export function dbProposals(db: Db): ProposalStore {
  return {
    async get(id) {
      return (await db.query<{ body: OpenProposal }>("select body from proposals where id = $1", [id]))[0]?.body;
    },
    async put(id, p) {
      await db.query("insert into proposals (id, body, expires) values ($1, $2::json, $3) on conflict (id) do update set body = excluded.body, expires = excluded.expires", [
        id,
        JSON.stringify(p),
        p.expires,
      ]);
    },
    async delete(id) {
      await db.query("delete from proposals where id = $1", [id]);
    },
  };
}

/** Adds to a counter for a stretch of time and returns the new total. One statement, so instances never lose a count. */
export async function bump(db: Sql, key: string, windowMs: number, now: number, by = 1): Promise<number> {
  const bucket = Math.floor(now / windowMs) * windowMs;
  const [r] = await db.query<{ n: number }>(
    "insert into counters (key, bucket, n, expires) values ($1, $2, $3, $4) on conflict (key, bucket) do update set n = counters.n + excluded.n returning n",
    [key, bucket, by, bucket + 2 * windowMs],
  );
  return r.n;
}

/** Each app's own limits, counted across instances in fixed windows. */
export function dbLimiter(db: Db): Limiter {
  return {
    async check(c, now) {
      const [a] = await db.query<{ settings: AppSettings }>("select settings from apps where id = $1", [c.app]);
      if (!a) return { ok: false, reason: "tenant_rate", retryAfterSeconds: 60 };
      const l = a.settings.limits;
      const tenant = JSON.stringify([c.app, c.tenant]);
      const day = Math.floor(now / DAY) * DAY;
      const [spent] = await db.query<{ n: number }>("select n from counters where key = $1 and bucket = $2", [`tokens:${tenant}`, day]);
      if (spent && spent.n >= l.tokensPerDay) return { ok: false, reason: "tenant_budget", retryAfterSeconds: Math.ceil((day + DAY - now) / 1000) };
      const wait = Math.max(1, Math.ceil((MINUTE - (now % MINUTE)) / 1000));
      if ((await bump(db, `user:${JSON.stringify([c.app, c.tenant, c.sub])}`, MINUTE, now)) > l.userPerMinute) return { ok: false, reason: "user_rate", retryAfterSeconds: wait };
      if ((await bump(db, `tenant:${tenant}`, MINUTE, now)) > l.tenantPerMinute) return { ok: false, reason: "tenant_rate", retryAfterSeconds: wait };
      return { ok: true };
    },
    async spend(c, tokens, now) {
      await bump(db, `tokens:${JSON.stringify([c.app, c.tenant])}`, DAY, now, tokens);
    },
  };
}

type AppTeam = TeamBilling & { team_id: string; metered: boolean; email_verified: boolean; settings: AppSettings };
const appTeam = async (db: Db, app: string) =>
  (
    await db.query<AppTeam>(
      "select t.id as team_id, t.plan, t.subscription_status, t.metered, u.email_verified, a.settings from apps a join teams t on t.id = a.team_id join users u on u.id = t.owner_id where a.id = $1",
      [app],
    )
  )[0];

export function dbUsage(db: Db, plans: Plan[]): UsageSink {
  return {
    async record(e) {
      const t = await appTeam(db, e.app);
      if (!t) return;
      const call = e.kind === "model_call" ? e : null;
      const cost = call ? modelCost(call.model, call) : null;
      if (call && cost === null) console.error(`[usage] no price is known for ${call.model}, so its use by ${e.app} is recorded but cannot be charged`);
      const billable = !!call && t.metered && !!planOf(plans, t)?.stripeMeteredPrice;
      await db.query(
        `insert into usage (team_id, app, tenant, at, kind, call_type, model, outcome, tokens, cost_usd, billable) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          t.team_id,
          e.app,
          e.tenant,
          Date.parse(e.at),
          e.kind,
          "callType" in e ? e.callType : null,
          call?.model ?? null,
          call?.outcome ?? (e.kind === "limited" ? e.reason : null),
          call ? call.input + call.output + call.cacheRead + call.cacheWrite : 0,
          cost,
          billable,
        ],
      );
    },
  };
}

export type MonthUsage = { requests: number; tokens: number; costUsd: number; unpriced: number };

/** Repairs are part of the request that caused them, though their tokens cost the same. */
export async function monthUsage(db: Sql, team: string, now: number): Promise<{ total: MonthUsage; apps: Record<string, MonthUsage> }> {
  const rows = await db.query<{ app: string } & MonthUsage>(
    `select app, count(*) filter (where call_type <> 'repair')::int as requests, coalesce(sum(tokens), 0) as tokens,
       coalesce(sum(cost_usd), 0) as "costUsd", count(*) filter (where cost_usd is null)::int as unpriced
     from usage where team_id = $1 and at >= $2 and kind = 'model_call' group by app`,
    [team, monthStart(now)],
  );
  const total: MonthUsage = { requests: 0, tokens: 0, costUsd: 0, unpriced: 0 };
  for (const r of rows) for (const k of Object.keys(total) as (keyof MonthUsage)[]) total[k] += r[k];
  return { total, apps: Object.fromEntries(rows.map(({ app, ...u }) => [app, u])) };
}

/** What end users read when their app may not call the model. It names no plan or price: that is between us and the team. */
export function admission(db: Db, plans: Plan[], now: () => number) {
  return async (c: TokenClaims): Promise<string | null> => {
    const t = await appTeam(db, c.app);
    const plan = t && planOf(plans, t);
    if (!t || !plan || !t.email_verified) return "The assistant is not switched on for this app yet.";
    const { total } = await monthUsage(db, t.team_id, now());
    const over = (limit: number | null, used: number) => limit !== null && used >= limit;
    if (over(plan.limits.requestsPerMonth, total.requests) || over(plan.limits.modelUsdPerMonth, total.costUsd))
      return "This app has used its assistant for this month. Its team can raise the limit.";
    return null;
  };
}

/** The model an app's team chose, or the plan's first when a changed plan no longer includes it. */
export function modelChoice(db: Db, plans: Plan[], make: (model: string) => ModelProvider) {
  const made = new Map<string, ModelProvider>();
  return async (c: TokenClaims) => {
    const t = await appTeam(db, c.app);
    const allowed = (t && planOf(plans, t)?.models) ?? [DEFAULT_MODEL];
    const chosen = t?.settings.models.anthropic ?? DEFAULT_MODEL;
    const id = allowed.includes(chosen) ? chosen : allowed[0];
    let p = made.get(id);
    if (!p) made.set(id, (p = make(id)));
    return p;
  };
}
