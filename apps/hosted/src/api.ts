import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { contractHash, type ContractManifest } from "@bisquejs/contract";
import {
  type Account,
  cap,
  defaultNotifications,
  defaultSettings,
  EMAIL,
  type HostApp,
  type HostedState,
  type Member,
  MIN_PASSWORD,
  normalizeEmail,
  originErrors,
  slugify,
  TEAM_ABILITIES,
  type TeamRole,
} from "@bisquejs/site/rules";
import { type Billing, BillingError } from "./billing";
import { bump, HASH, monthUsage, storeContract } from "./conductor";
import type { Db, Sql } from "./db";
import type { Mailer } from "./mail";
import { type Plan, planOf } from "./plans";
import { checkPassword, hashPassword, hashToken, randomId, randomToken, type Vault } from "./secrets";
import { ContractModelSchema, PushSchema, SettingsSchema, text } from "./validate";

export type ApiOptions = {
  db: Db;
  vault: Vault;
  mailer: Mailer;
  plans: Plan[];
  billing: Billing | null;
  /** Where people open the dashboard, e.g. https://app.example.com. */
  publicUrl: string;
  /** The caller's address, for limiting sign-in attempts. */
  clientIp: (c: Context) => string;
  now: () => number;
};

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SESSION_MS = 30 * DAY;
const LINK_MS = { verify: 3 * DAY, email: DAY, reset: HOUR };
const INVITE_MS = 7 * DAY;

class Refused extends Error {
  constructor(
    readonly errors: Record<string, string>,
    readonly status: 400 | 401 | 403 | 404 | 409 | 429 = 400,
  ) {
    super(Object.values(errors)[0]);
  }
}
const refuse = (field: string, message: string, status?: Refused["status"]): never => {
  throw new Refused({ [field]: message }, status);
};

type Ability = (typeof TEAM_ABILITIES)[number]["id"];
type User = {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  password_changed_at: number | null;
  email_verified: boolean;
  notifications: Account["notifications"];
  created_at: number;
};
type Me = { user: User; session: string; team: string; role: TeamRole };
type AppRow = {
  id: string;
  team_id: string;
  name: string;
  origins: string[];
  publishable_key: string;
  secret_key: string;
  done: string[];
  settings: HostApp["settings"];
  contract: HostApp["contract"];
  created_at: number;
};
type Env = { Variables: { me: Me } };

const iso = (ms: number) => new Date(ms).toISOString();
const can = (role: TeamRole, a: Ability) => (TEAM_ABILITIES.find((x) => x.id === a)!.roles as readonly string[]).includes(role);

const roleOf = z.enum(["admin", "developer", "viewer"]);
const GeneralSchema = z.object({ name: text(80), origins: z.string().max(5000), environment: z.enum(["development", "production"]) });
const NotificationsSchema = z.object({ automationAlerts: z.boolean(), reviewReminders: z.boolean(), weeklyUsage: z.boolean(), productNews: z.boolean() }).strict();
const What = z
  .string()
  .max(200)
  .transform((s) => s.replace(/\s+/g, " "));

/**
 * The dashboard's API. Every answer to a change carries the whole state the
 * caller may see, so the page never has to guess what the change did. The
 * caller's team and role come from the session, never from the request.
 */
export function createApi(o: ApiOptions) {
  const { db, vault, mailer, plans, billing, now } = o;
  const origin = new URL(o.publicUrl).origin;
  const secure = origin.startsWith("https:");
  const COOKIE = secure ? "__Host-bisque" : "bisque";
  const api = new Hono<Env>();

  api.onError((e, c) => {
    if (e instanceof Refused) return c.json({ ok: false, errors: e.errors }, e.status);
    if (e instanceof BillingError) return c.json({ ok: false, errors: { form: e.message } }, 400);
    console.error(e);
    return c.json({ ok: false, errors: { form: "Something went wrong on our side. Try again in a moment." } }, 500);
  });

  api.use("*", async (c, next) => {
    c.header("cache-control", "no-store");
    // Cookies travel with requests other sites make, so a change must come from our own pages.
    if (c.req.method !== "GET" && c.req.header("origin") !== origin) refuse("form", "This request did not come from the dashboard.", 403);
    await next();
  });

  // ── Sessions ──────────────────────────────────────────────────────────

  const read = async <T>(c: Context, schema: z.ZodType<T>): Promise<T> => {
    const r = schema.safeParse(await c.req.json().catch(() => null));
    if (r.success) return r.data;
    const i = r.error.issues[0];
    throw new Refused({ [String(i.path[0] ?? "form")]: `This isn't valid: ${i.message}` });
  };

  async function signIn(c: Context, userId: string, team?: string) {
    const token = randomToken();
    await db.query("insert into sessions (hash, user_id, team_id, expires) values ($1, $2, $3, $4)", [hashToken(token), userId, team ?? null, now() + SESSION_MS]);
    setCookie(c, COOKIE, token, { httpOnly: true, sameSite: "Lax", secure, path: "/", maxAge: SESSION_MS / 1000 });
    return hashToken(token);
  }

  async function whoIs(session: string | undefined): Promise<Me | null> {
    if (!session) return null;
    const [u] = await db.query<User & { team_id: string | null }>("select u.*, s.team_id from sessions s join users u on u.id = s.user_id where s.hash = $1 and s.expires > $2", [
      session,
      now(),
    ]);
    if (!u) return null;
    // The role is read on every request, so losing a role or a membership takes effect at once.
    const teams = await db.query<{ id: string; role: TeamRole }>(
      "select id, 'owner' as role from teams where owner_id = $1 union all select team_id, role from members where user_id = $1",
      [u.id],
    );
    const t = teams.find((x) => x.id === u.team_id) ?? teams.find((x) => x.role === "owner")!;
    return { user: u, session, team: t.id, role: t.role };
  }
  const sessionOf = (c: Context) => {
    const t = getCookie(c, COOKIE);
    return t ? hashToken(t) : undefined;
  };

  const signedIn = async (c: Context<Env>, next: () => Promise<void>) => {
    const me = await whoIs(sessionOf(c));
    if (!me) return refuse("form", "Log in again to continue.", 401);
    c.set("me", me);
    await next();
  };
  const need = (me: Me, a: Ability) => {
    if (!can(me.role, a)) refuse("form", "Your role on this team doesn't allow that. Ask an owner or admin.", 403);
  };
  async function slow(key: string, max: number, windowMs: number) {
    if ((await bump(db, key, windowMs, now())) > max) refuse("form", "Too many attempts. Wait a while, then try again.", 429);
  }

  // ── State ─────────────────────────────────────────────────────────────

  async function stateFor(me: Me): Promise<HostedState> {
    const [team] = await db.query<{
      name: string;
      owner_id: string;
      owner_name: string;
      owner_email: string;
      plan: string | null;
      subscription_status: string | null;
      stripe_customer: string | null;
      period_end: number | null;
      cancels_at: number | null;
    }>("select t.*, u.name as owner_name, u.email as owner_email from teams t join users u on u.id = t.owner_id where t.id = $1", [me.team]);
    const teams = await db.query<{ id: string; name: string; role: TeamRole }>(
      "select id, name, 'owner' as role from teams where owner_id = $1 union all select t.id, t.name, m.role from members m join teams t on t.id = m.team_id where m.user_id = $1",
      [me.user.id],
    );
    const members = await db.query<{ id: string; email: string; name: string; role: Member["role"]; at: number; active: boolean }>(
      `select m.id, u.email, u.name, m.role, m.created_at as at, true as active from members m join users u on u.id = m.user_id where m.team_id = $1
       union all select id, email, name, role, created_at, false from invites where team_id = $1 and expires > $2 order by at`,
      [me.team, now()],
    );
    const rows = await db.query<AppRow>("select * from apps where team_id = $1 order by created_at", [me.team]);
    const pushes = await db.query<{ app: string; version: string; hash: string; at: number; by: string }>(
      `select c.app, c.manifest->>'version' as version, c.hash, c.pushed_at as at, c.pushed_by as by from contracts c join apps a on a.id = c.app where a.team_id = $1 order by c.pushed_at desc limit 500`,
      [me.team],
    );
    const activity = await db.query<{ app: string; at: number; who: string; what: string }>(
      `select x.app, x.at, x.who, x.what from (select v.*, row_number() over (partition by v.app order by v.n desc) as i from activity v join apps a on a.id = v.app where a.team_id = $1) x where x.i <= 100 order by x.n desc`,
      [me.team],
    );
    const used = await monthUsage(db, me.team, now());
    const plan = planOf(plans, team);
    const u = me.user;
    return {
      account: {
        id: u.id,
        name: u.name,
        email: u.email,
        company: team.name,
        createdAt: iso(u.created_at),
        notifications: u.notifications,
        ...(u.password_changed_at ? { passwordChangedAt: iso(u.password_changed_at) } : {}),
      },
      // The page looks its apps and team up by the signed-in account.
      members: members.map((m) => ({ id: m.id, teamOf: u.id, email: m.email, name: m.name, role: m.role, status: m.active ? "active" : "invited", invitedAt: iso(m.at) })),
      apps: rows.map((a) => ({
        id: a.id,
        name: a.name,
        ownerId: u.id,
        origins: a.origins,
        publishableKey: a.publishable_key,
        // Never the key itself: it is fetched when someone who may see it asks.
        secretKey: "",
        done: a.done,
        createdAt: iso(a.created_at),
        settings: a.settings,
        contract: a.contract,
        pushes: pushes.filter((p) => p.app === a.id).map((p) => ({ version: p.version, hash: p.hash, at: iso(p.at), by: p.by })),
        activity: activity.filter((x) => x.app === a.id).map((x) => ({ at: iso(x.at), who: x.who, what: x.what })),
      })),
      hosted: {
        role: me.role,
        team: me.team,
        teams,
        verified: u.email_verified,
        owner: { name: team.owner_name, email: team.owner_email, you: team.owner_id === u.id },
        conductorUrl: origin,
        usage: used.apps,
        billing: {
          on: !!billing,
          plan: plan && { id: plan.id, name: plan.name, limits: plan.limits, models: plan.models, metered: !!plan.stripeMeteredPrice },
          status: team.subscription_status,
          customer: !!team.stripe_customer,
          renewsAt: team.period_end ? iso(team.period_end) : null,
          cancelsAt: team.cancels_at ? iso(team.cancels_at) : null,
          usage: used.total,
          seats: 1 + members.length,
        },
      },
    };
  }

  const answer = async (c: Context<Env>, value: unknown = null, session?: string) => {
    const me = await whoIs(session ?? c.get("me")?.session);
    return c.json({ ok: true, value, state: me && (await stateFor(me)) });
  };

  // ── Signing up and in ─────────────────────────────────────────────────

  async function link(kind: keyof typeof LINK_MS, user: { id: string }, email: string) {
    const token = randomToken();
    await db.query("insert into links (hash, kind, user_id, email, expires) values ($1, $2, $3, $4, $5)", [hashToken(token), kind, user.id, email, now() + LINK_MS[kind]]);
    return `${o.publicUrl}/${kind === "reset" ? "reset" : "verify"}?token=${token}`;
  }
  const useLink = async (sql: Sql, token: string, kinds: string[]) =>
    (
      await sql.query<{ kind: string; user_id: string; email: string }>(
        "delete from links where hash = $1 and kind = any($2::text[]) and expires > $3 returning kind, user_id, email",
        [hashToken(token), kinds, now()],
      )
    )[0] ?? refuse("form", "This link has expired or was already used. Ask for a new one.");
  const sendVerify = async (u: { id: string; email: string; name: string }) =>
    mailer.send({
      to: u.email,
      subject: "Confirm your email address",
      text: `Hello ${u.name},\n\nOpen this link to confirm your address:\n${await link("verify", u, u.email)}\n\nIt works for three days. If you didn't sign up, ignore this message.\n`,
    });
  const taken = async (email: string) => (await db.query("select 1 as x from users where email = $1", [email])).length > 0;
  const passwordProblem = (p: string) => (p.length < MIN_PASSWORD ? `Use at least ${MIN_PASSWORD} characters.` : p.length > 500 ? "Use at most 500 characters." : null);

  api.get("/state", async (c) => {
    const me = await whoIs(sessionOf(c));
    return c.json({ ok: true, value: null, state: me && (await stateFor(me)) });
  });

  api.post("/signup", async (c) => {
    await slow(`signup:${o.clientIp(c)}`, 10, HOUR);
    const b = await read(c, z.object({ name: text(80), email: z.string().max(254), company: text(80), password: z.string() }));
    const email = normalizeEmail(b.email);
    const errors: Record<string, string> = {};
    if (!b.name) errors.name = "Enter your name.";
    if (!EMAIL.test(email)) errors.email = "Enter an email address like you@company.com.";
    else if (await taken(email)) errors.email = "There is already an account with this email. Log in instead.";
    if (!b.company) errors.company = "Enter your company or project.";
    const pw = passwordProblem(b.password);
    if (pw) errors.password = pw;
    if (Object.keys(errors).length) throw new Refused(errors);
    const id = randomId("acct");
    const hash = await hashPassword(b.password);
    await db.tx(async (sql) => {
      const made = await sql.query(
        "insert into users (id, email, name, password_hash, notifications, created_at) values ($1, $2, $3, $4, $5::json, $6) on conflict (email) do nothing returning id",
        [id, email, b.name, hash, JSON.stringify(defaultNotifications()), now()],
      );
      if (!made.length) refuse("email", "There is already an account with this email. Log in instead.");
      await sql.query("insert into teams (id, owner_id, name, created_at) values ($1, $2, $3, $4)", [randomId("team"), id, b.company, now()]);
    });
    // The account exists either way; the dashboard offers to send the message again.
    await sendVerify({ id, email, name: b.name }).catch((e) => console.error("[mail]", e));
    return answer(c, null, await signIn(c, id));
  });

  api.post("/login", async (c) => {
    const b = await read(c, z.object({ email: z.string().max(254), password: z.string().max(500) }));
    const email = normalizeEmail(b.email);
    await slow(`login-ip:${o.clientIp(c)}`, 60, HOUR / 4);
    await slow(`login:${email}`, 10, HOUR / 4);
    const [u] = await db.query<User>("select * from users where email = $1", [email]);
    if (!(await checkPassword(b.password, u?.password_hash))) refuse("password", "That email and password don't match an account.");
    return answer(c, null, await signIn(c, u.id));
  });

  api.post("/logout", async (c) => {
    await db.query("delete from sessions where hash = $1", [sessionOf(c) ?? ""]);
    deleteCookie(c, COOKIE, { path: "/", secure });
    return c.json({ ok: true, value: null, state: null });
  });

  api.post("/forgot", async (c) => {
    const b = await read(c, z.object({ email: z.string().max(254) }));
    const email = normalizeEmail(b.email);
    await slow(`forgot-ip:${o.clientIp(c)}`, 20, HOUR);
    await slow(`forgot:${email}`, 5, HOUR);
    const [u] = await db.query<User>("select * from users where email = $1", [email]);
    // Sent in the background, so the answer is the same, and as quick, whether or not the account exists.
    if (u)
      void link("reset", u, email)
        .then((url) =>
          mailer.send({
            to: email,
            subject: "Choose a new password",
            text: `Hello ${u.name},\n\nOpen this link to choose a new password:\n${url}\n\nIt works for one hour. If you didn't ask for it, ignore this message; your password stays as it is.\n`,
          }),
        )
        .catch((e) => console.error("[mail]", e));
    return c.json({ ok: true, value: null });
  });

  api.post("/reset", async (c) => {
    await slow(`reset:${o.clientIp(c)}`, 30, HOUR);
    const b = await read(c, z.object({ token: z.string().max(100), password: z.string() }));
    const pw = passwordProblem(b.password);
    if (pw) refuse("password", pw);
    const hash = await hashPassword(b.password);
    const user = await db.tx(async (sql) => {
      const l = await useLink(sql, b.token, ["reset"]);
      // The link reached this inbox, so the address is confirmed too, unless it has changed since.
      await sql.query("update users set password_hash = $2, password_changed_at = $3, email_verified = email_verified or email = $4 where id = $1", [
        l.user_id,
        hash,
        now(),
        l.email,
      ]);
      await sql.query("delete from sessions where user_id = $1", [l.user_id]);
      await sql.query("delete from links where user_id = $1 and kind = 'reset'", [l.user_id]);
      return l.user_id;
    });
    return answer(c, null, await signIn(c, user));
  });

  api.post("/verify", async (c) => {
    await slow(`verify:${o.clientIp(c)}`, 60, HOUR);
    const b = await read(c, z.object({ token: z.string().max(100) }));
    const email = await db.tx(async (sql) => {
      const l = await useLink(sql, b.token, ["verify", "email"]);
      if (l.kind === "email") {
        if ((await sql.query("select 1 as x from users where email = $1 and id <> $2", [l.email, l.user_id])).length) refuse("form", "Another account now uses this address.");
        await sql.query("update users set email = $2, email_verified = true where id = $1", [l.user_id, l.email]);
        // Password links sent to the old address stop working.
        await sql.query("delete from links where user_id = $1", [l.user_id]);
      } else await sql.query("update users set email_verified = true where id = $1 and email = $2", [l.user_id, l.email]);
      return l.email;
    });
    return answer(c, email, sessionOf(c));
  });

  api.post("/invite", async (c) => {
    await slow(`invite:${o.clientIp(c)}`, 60, HOUR);
    const b = await read(c, z.object({ token: z.string().max(100) }));
    const [i] = await db.query("select i.email, i.role, t.name as team from invites i join teams t on t.id = i.team_id where i.hash = $1 and i.expires > $2", [
      hashToken(b.token),
      now(),
    ]);
    return i ? c.json({ ok: true, value: i }) : refuse("form", "This invitation has expired or was withdrawn. Ask for a new one.");
  });

  // ── Everything below needs a session ──────────────────────────────────

  api.use("/account/*", signedIn);
  api.use("/team/*", signedIn);
  api.use("/apps/*", signedIn);
  api.use("/billing/*", signedIn);

  api.post("/account/resend", async (c) => {
    const { user } = c.get("me");
    await slow(`resend:${user.id}`, 5, HOUR);
    if (!user.email_verified) await sendVerify(user);
    return answer(c);
  });

  api.post("/account/profile", async (c) => {
    const me = c.get("me");
    const b = await read(c, z.object({ name: text(80), email: z.string().max(254), company: text(80) }));
    const email = normalizeEmail(b.email);
    const errors: Record<string, string> = {};
    if (!b.name) errors.name = "Enter your name.";
    if (!EMAIL.test(email)) errors.email = "Enter an email address like you@company.com.";
    else if (email !== me.user.email && (await taken(email))) errors.email = "Another account uses this email.";
    if (me.role === "owner" && !b.company) errors.company = "Enter your company or project.";
    if (Object.keys(errors).length) throw new Refused(errors);
    await db.query("update users set name = $2 where id = $1", [me.user.id, b.name]);
    if (me.role === "owner") await db.query("update teams set name = $2 where id = $1", [me.team, b.company]);
    let note = null;
    if (email !== me.user.email) {
      // The new address takes over only once someone has opened a link sent to it.
      await slow(`email:${me.user.id}`, 5, HOUR);
      await mailer.send({
        to: email,
        subject: "Confirm your new email address",
        text: `Hello ${b.name},\n\nOpen this link to log in with this address from now on:\n${await link("email", me.user, email)}\n\nIt works for one day. If you didn't ask for it, ignore this message.\n`,
      });
      note = `Open the link we sent to ${email} to switch to it. Until then you log in with ${me.user.email}.`;
    }
    return answer(c, note);
  });

  api.post("/account/password", async (c) => {
    const me = c.get("me");
    const b = await read(c, z.object({ current: z.string().max(500), next: z.string(), confirm: z.string() }));
    await slow(`password:${me.user.id}`, 10, HOUR / 4);
    const errors: Record<string, string> = {};
    if (!(await checkPassword(b.current, me.user.password_hash))) errors.current = "This isn't your current password.";
    const pw = passwordProblem(b.next);
    if (pw) errors.next = pw;
    else if (b.next === b.current) errors.next = "Choose a password you aren't using now.";
    if (b.confirm !== b.next) errors.confirm = "This doesn't match the new password.";
    if (Object.keys(errors).length) throw new Refused(errors);
    const hash = await hashPassword(b.next);
    await db.tx(async (sql) => {
      await sql.query("update users set password_hash = $2, password_changed_at = $3 where id = $1", [me.user.id, hash, now()]);
      await sql.query("delete from sessions where user_id = $1 and hash <> $2", [me.user.id, me.session]);
      await sql.query("delete from links where user_id = $1 and kind = 'reset'", [me.user.id]);
    });
    return answer(c, iso(now()));
  });

  api.post("/account/notifications", async (c) => {
    const n = await read(c, NotificationsSchema);
    await db.query("update users set notifications = $2::json where id = $1", [c.get("me").user.id, JSON.stringify(n)]);
    return answer(c);
  });

  api.post("/account/delete", async (c) => {
    const me = c.get("me");
    const b = await read(c, z.object({ confirm: z.string().max(254) }));
    if (normalizeEmail(b.confirm) !== me.user.email) refuse("confirm", `Type ${me.user.email} to confirm.`);
    const [own] = await db.query<{ id: string }>("select id from teams where owner_id = $1", [me.user.id]);
    // First, because a deleted account must not leave a subscription behind that nobody can cancel.
    await billing?.close(own.id).catch((e) => {
      console.error("[billing]", e);
      refuse("confirm", "We couldn't end your subscription at Stripe, so nothing was deleted. Try again in a few minutes.");
    });
    await db.query("delete from users where id = $1", [me.user.id]);
    deleteCookie(c, COOKIE, { path: "/", secure });
    return c.json({ ok: true, value: null, state: null });
  });

  // ── Team ──────────────────────────────────────────────────────────────

  api.post("/team/switch", async (c) => {
    const me = c.get("me");
    const b = await read(c, z.object({ team: z.string() }));
    const mine = await db.query("select id from teams where id = $1 and owner_id = $2 union all select team_id from members where team_id = $1 and user_id = $2", [
      b.team,
      me.user.id,
    ]);
    if (!mine.length) refuse("form", "You aren't on that team.", 404);
    await db.query("update sessions set team_id = $2 where hash = $1", [me.session, b.team]);
    return answer(c);
  });

  api.post("/team/invite", async (c) => {
    const me = c.get("me");
    need(me, "team");
    const b = await read(c, z.object({ email: z.string().max(254), name: text(80), role: roleOf }));
    const email = normalizeEmail(b.email);
    if (!me.user.email_verified) refuse("email", "Confirm your own email address first. The link is in your inbox.");
    if (!EMAIL.test(email)) refuse("email", "Enter an email address like them@company.com.");
    if (email === me.user.email) refuse("email", "That's you. You're already on the team.");
    await slow(`invites:${me.team}`, 30, DAY);
    const token = randomToken();
    const id = randomId("mem");
    const [team] = await db.query<{ name: string }>("select name from teams where id = $1", [me.team]);
    await db.tx(async (sql) => {
      const [t] = await sql.query<{ plan: string | null; subscription_status: string | null }>("select plan, subscription_status from teams where id = $1 for update", [me.team]);
      await sql.query("delete from invites where team_id = $1 and expires <= $2", [me.team, now()]);
      const on = await sql.query<{ email: string }>(
        "select u.email from members m join users u on u.id = m.user_id where m.team_id = $1 union all select u.email from teams t join users u on u.id = t.owner_id where t.id = $1 union all select email from invites where team_id = $1",
        [me.team],
      );
      if (on.some((x) => x.email === email)) refuse("email", "This person is already on the team or invited.");
      const seats = planOf(plans, t)?.limits.seats ?? null;
      if (seats !== null && on.length >= seats) refuse("email", `Your plan has room for ${seats} ${seats === 1 ? "person" : "people"}. Choose a larger one under Billing.`);
      await sql.query("insert into invites (id, hash, team_id, email, name, role, created_at, expires) values ($1, $2, $3, $4, $5, $6, $7, $8)", [
        id,
        hashToken(token),
        me.team,
        email,
        b.name,
        b.role,
        now(),
        now() + INVITE_MS,
      ]);
    });
    try {
      await mailer.send({
        to: email,
        subject: `Join ${team.name} on Bisque`,
        text: `Hello,\n\n${me.user.name} (${me.user.email}) invited you to the ${team.name} team as ${b.role}.\n\nOpen this link to join:\n${o.publicUrl}/invite?token=${token}\n\nIt works for seven days. If you weren't expecting it, ignore this message.\n`,
      });
    } catch (e) {
      console.error("[mail]", e);
      await db.query("delete from invites where id = $1", [id]);
      refuse("email", "We couldn't send the message, so nobody was invited. Try again in a moment.");
    }
    return answer(c, { email });
  });

  api.post("/team/join", async (c) => {
    const me = c.get("me");
    const b = await read(c, z.object({ token: z.string().max(100) }));
    await db.tx(async (sql) => {
      const [i] = await sql.query<{ team_id: string; email: string; role: string }>("select team_id, email, role from invites where hash = $1 and expires > $2 for update", [
        hashToken(b.token),
        now(),
      ]);
      if (!i) return refuse("form", "This invitation has expired or was withdrawn. Ask for a new one.");
      if (i.email !== me.user.email) refuse("form", `This invitation is for ${i.email}, and you're logged in as ${me.user.email}. Log in with the invited address.`);
      await sql.query("insert into members (id, team_id, user_id, role, created_at) values ($1, $2, $3, $4, $5) on conflict (team_id, user_id) do nothing", [
        randomId("mem"),
        i.team_id,
        me.user.id,
        i.role,
        now(),
      ]);
      await sql.query("delete from invites where hash = $1", [hashToken(b.token)]);
      // The link was sent to this address, so opening it confirms the address too.
      await sql.query("update users set email_verified = true where id = $1", [me.user.id]);
      await sql.query("update sessions set team_id = $2 where hash = $1", [me.session, i.team_id]);
    });
    return answer(c);
  });

  api.post("/team/members/:id/role", async (c) => {
    const me = c.get("me");
    need(me, "team");
    const b = await read(c, z.object({ role: roleOf }));
    for (const table of ["members", "invites"]) await db.query(`update ${table} set role = $3 where id = $1 and team_id = $2`, [c.req.param("id"), me.team, b.role]);
    return answer(c);
  });

  api.post("/team/members/:id/remove", async (c) => {
    const me = c.get("me");
    const id = c.req.param("id");
    const self = (await db.query("select 1 as x from members where id = $1 and team_id = $2 and user_id = $3", [id, me.team, me.user.id])).length > 0;
    // Anyone may leave a team.
    if (!self) need(me, "team");
    for (const table of ["members", "invites"]) await db.query(`delete from ${table} where id = $1 and team_id = $2`, [id, me.team]);
    return answer(c);
  });

  // ── Apps ──────────────────────────────────────────────────────────────

  const appOf = async (c: Context<Env>, a: Ability, sql: Sql = db): Promise<AppRow> => {
    const me = c.get("me");
    need(me, a);
    const [app] = await sql.query<AppRow>("select * from apps where id = $1 and team_id = $2", [c.req.param("id"), me.team]);
    return app ?? refuse("form", "This team has no such app.", 404);
  };
  const log = (sql: Sql, app: string, me: Me, what: string) => sql.query("insert into activity (app, at, who, what) values ($1, $2, $3, $4)", [app, now(), me.user.name, what]);
  const newKeys = (id: string) => ({ publishable: `pk_live_${randomToken().slice(0, 24)}`, secret: vault.seal(`sk_live_${randomToken()}`, id) });

  api.post("/apps/new", async (c) => {
    const me = c.get("me");
    need(me, "keys");
    const b = await read(c, GeneralSchema.extend({ contract: z.object({ model: ContractModelSchema }).nullish() }));
    const id = slugify(b.name);
    const errors: Record<string, string> = {};
    if (!id) errors.name = "Enter a name with at least one letter or number.";
    const og = originErrors(b.origins, b.environment);
    if (og.error) errors.origins = og.error;
    if (Object.keys(errors).length) throw new Refused(errors);
    const keys = newKeys(id);
    await db.tx(async (sql) => {
      // Locked, so two requests at once cannot both take the plan's last app.
      const [t] = await sql.query<{ plan: string | null; subscription_status: string | null }>("select plan, subscription_status from teams where id = $1 for update", [me.team]);
      const limit = planOf(plans, t)?.limits.apps ?? null;
      const [{ n }] = await sql.query<{ n: number }>("select count(*)::int as n from apps where team_id = $1", [me.team]);
      if (limit !== null && n >= limit) refuse("name", `Your plan has room for ${limit} ${limit === 1 ? "app" : "apps"}. Choose a larger one under Billing.`);
      const settings = { ...defaultSettings(), environment: b.environment };
      const models = planOf(plans, t)?.models;
      if (models && !models.includes(settings.models.anthropic)) settings.models.anthropic = models[0];
      const made = await sql.query(
        `insert into apps (id, team_id, name, origins, publishable_key, secret_key, settings, contract, created_at) values ($1, $2, $3, $4::jsonb, $5, $6, $7::json, $8::json, $9) on conflict (id) do nothing returning id`,
        [
          id,
          me.team,
          b.name,
          JSON.stringify(og.origins),
          keys.publishable,
          keys.secret,
          JSON.stringify(settings),
          b.contract ? JSON.stringify({ model: { ...b.contract.model, app: id }, review: null, attachedAt: iso(now()) }) : null,
          now(),
        ],
      );
      // Tokens name the app, so an id belongs to one team only.
      if (!made.length) refuse("name", `The id "${id}" is taken. Try a name that includes your company.`);
      await log(sql, id, me, b.contract ? `Created the app with the ${b.contract.model.app} contract from the playground` : "Created the app");
    });
    return answer(c, { id, contract: !!b.contract });
  });

  api.post("/apps/:id/general", async (c) => {
    const a = await appOf(c, "settings");
    const b = await read(c, GeneralSchema);
    const errors: Record<string, string> = {};
    if (!b.name) errors.name = "Enter a name.";
    const og = originErrors(b.origins, b.environment);
    if (og.error) errors.origins = og.error;
    if (Object.keys(errors).length) throw new Refused(errors);
    const changes = [
      a.name !== b.name && `renamed it to ${b.name}`,
      a.origins.join() !== og.origins.join() && "changed the allowed origins",
      a.settings.environment !== b.environment && `moved it to ${b.environment}`,
    ].filter(Boolean);
    const settings = { ...a.settings, environment: b.environment, requireSignature: b.environment === "production" || a.settings.requireSignature };
    await db.tx(async (sql) => {
      await sql.query("update apps set name = $2, origins = $3::jsonb, settings = $4::json where id = $1", [a.id, b.name, JSON.stringify(og.origins), JSON.stringify(settings)]);
      if (changes.length) await log(sql, a.id, c.get("me"), cap(changes.join(", ")));
    });
    return answer(c);
  });

  api.post("/apps/:id/settings", async (c) => {
    const a = await appOf(c, "settings");
    const b = await read(c, z.object({ settings: SettingsSchema, what: What }));
    const [t] = await db.query<{ plan: string | null; subscription_status: string | null }>("select plan, subscription_status from teams where id = $1", [a.team_id]);
    const plan = planOf(plans, t);
    if (plan && b.settings.models.anthropic !== a.settings.models.anthropic && !plan.models.includes(b.settings.models.anthropic))
      refuse("form", "Your plan doesn't include that model.");
    // The environment is changed only where its origins are checked.
    const settings = { ...b.settings, environment: a.settings.environment, requireSignature: a.settings.environment === "production" || b.settings.requireSignature };
    await db.tx(async (sql) => {
      await sql.query("update apps set settings = $2::json where id = $1", [a.id, JSON.stringify(settings)]);
      await log(sql, a.id, c.get("me"), b.what);
    });
    return answer(c);
  });

  api.post("/apps/:id/contract", async (c) => {
    const a = await appOf(c, "settings");
    const b = await read(c, z.object({ model: ContractModelSchema.nullable(), what: What.optional() }));
    await db.tx(async (sql) => {
      await sql.query("update apps set contract = $2::json where id = $1", [a.id, b.model ? JSON.stringify({ model: b.model, review: null, attachedAt: iso(now()) }) : null]);
      await log(sql, a.id, c.get("me"), b.what ?? (b.model ? "Changed the contract" : "Removed the contract"));
    });
    return answer(c);
  });

  api.post("/apps/:id/sign", async (c) => {
    const a = await appOf(c, "sign");
    const me = c.get("me");
    const b = await read(
      c,
      z.object({ review: z.object({ version: z.string().max(40), contractHash: z.string().regex(HASH), acknowledged: z.array(z.string().max(300)).max(5000) }) }),
    );
    if (!a.contract) return refuse("form", "This app has no contract to sign.");
    // Who signed, and when, is what the session says, not what the page sent.
    const review = {
      app: a.id,
      version: b.review.version,
      contractHash: b.review.contractHash,
      signer: `${me.user.name} <${me.user.email}>`,
      signedAt: iso(now()),
      acknowledged: b.review.acknowledged,
    };
    await db.tx(async (sql) => {
      await sql.query("update apps set contract = $2::json where id = $1", [a.id, JSON.stringify({ ...a.contract, review })]);
      await log(sql, a.id, me, `Signed the review for ${review.version}`);
    });
    return answer(c);
  });

  api.post("/apps/:id/push", async (c) => {
    const a = await appOf(c, "sign");
    const { manifest: m } = await read(c, PushSchema);
    const manifest = m as unknown as ContractManifest;
    if (manifest.app !== a.id) refuse("form", `The contract's app is ${manifest.app}, not ${a.id}.`);
    const hash = await contractHash(manifest);
    const review = a.contract?.review;
    const signed = review?.contractHash === hash;
    if (!signed && a.settings.requireSignature) refuse("form", "Sign the review for this exact contract first.");
    const reused = await db.query("select 1 as x from contracts where app = $1 and hash <> $2 and manifest->>'version' = $3", [a.id, hash, manifest.version]);
    if (reused.length) refuse("form", `Version ${manifest.version} was already pushed with a different contract. Bump the version, sign, then push.`);
    await db.tx((sql) =>
      storeContract(
        sql,
        { manifest, hash, review: signed ? review : { contractHash: hash, signer: "(unsigned, development)", signedAt: "" }, pushedAt: iso(now()) },
        { signed, by: c.get("me").user.name, at: now() },
      ),
    );
    return answer(c);
  });

  api.post("/apps/:id/secret", async (c) => {
    const a = await appOf(c, "secret");
    return c.json({ ok: true, value: vault.open(a.secret_key, a.id) });
  });

  api.post("/apps/:id/rotate", async (c) => {
    const a = await appOf(c, "keys");
    const k = newKeys(a.id);
    await db.tx(async (sql) => {
      await sql.query("update apps set publishable_key = $2, secret_key = $3 where id = $1", [a.id, k.publishable, k.secret]);
      await log(sql, a.id, c.get("me"), "Rotated the keys");
    });
    return answer(c);
  });

  api.post("/apps/:id/step", async (c) => {
    const a = await appOf(c, "settings");
    const { step } = await read(c, z.object({ step: z.string().max(60) }));
    const done = a.done.includes(step) ? a.done.filter((s) => s !== step) : [...a.done, step].slice(-50);
    await db.query("update apps set done = $2::json where id = $1", [a.id, JSON.stringify(done)]);
    return answer(c);
  });

  api.post("/apps/:id/delete", async (c) => {
    const a = await appOf(c, "keys");
    await db.query("delete from apps where id = $1", [a.id]);
    return answer(c);
  });

  // ── Billing ───────────────────────────────────────────────────────────

  api.get("/billing/plans", async (c) => {
    const prices = billing
      ? await billing.priceTexts().catch((e): Record<string, string> => {
          console.error("[billing]", e);
          return {};
        })
      : {};
    return c.json({
      ok: true,
      value: plans.map((p) => ({
        id: p.id,
        name: p.name,
        describe: p.describe ?? "",
        limits: p.limits,
        models: p.models,
        metered: !!p.stripeMeteredPrice,
        paid: !!p.stripePrice,
        price: prices[p.id] ?? null,
      })),
    });
  });
  const paying = (c: Context<Env>) => {
    need(c.get("me"), "billing");
    return billing ?? refuse("form", "Billing isn't set up on this server.");
  };
  api.post("/billing/checkout", async (c) => {
    const b = paying(c);
    if (!c.get("me").user.email_verified) refuse("form", "Confirm your email address first. The link is in your inbox.");
    return c.json({ ok: true, value: await b.checkout(c.get("me").team, (await read(c, z.object({ plan: z.string() }))).plan) });
  });
  api.post("/billing/portal", async (c) => c.json({ ok: true, value: await paying(c).portal(c.get("me").team) }));

  return api;
}
