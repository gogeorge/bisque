import { BisqueError, type Role } from "@bisque/core";
import type { ContractManifest } from "@bisque/contract";
import { type Row, type SqlDialect, type SqlFragment, type SqlQuery, serveDistinct, serveQuery, serveSql, serveSqlDistinct } from "@bisque/ir";

/**
 * Where the signed-in user's rows come from: whole resources in memory
 * (`load`, as for serveQuery), or a database the query runs in (`from` and
 * `query`, as for serveSql). The role and the tenant scoping come from the
 * host's own session, never from the request.
 */
export type QuerySession = { manifest: ContractManifest; role: Role } & (
  | { load: (resource: string) => Promise<Row[]> }
  | { from: (resource: string) => SqlFragment; query: SqlQuery; dialect?: SqlDialect }
);

/** A query is a few hundred bytes; anything near this is not one. */
const MAX_BODY_BYTES = 64 * 1024;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/**
 * The route `remoteExecutor` calls, for hosts whose data lives on their server:
 *
 * ```ts
 * // app/api/views/query/route.ts
 * export const { POST, GET } = createQueryRoute(async (req) => {
 *   const s = await getSession(req);
 *   return s ? { manifest, role: s.role, from: (r) => scopedTable(r, { tenant_id: s.tenant }), query: (t, v) => pool.query(t, v).then((r) => r.rows) } : null;
 * });
 * ```
 *
 * POST runs a query (`{ ir, params?, today? }`); GET `?resource=&field=`
 * returns a shared field's distinct values. Refusals are 400 with the
 * validator's problems; anything else is a 500 that says nothing about the
 * data or the database.
 */
export function createQueryRoute(read: (req: Request) => Promise<QuerySession | null>, opts: { onError?: (e: unknown) => void } = {}) {
  const run = async (req: Request, body: (s: QuerySession) => Promise<unknown>) => {
    try {
      const s = await read(req);
      if (!s) return json({ error: "not signed in" }, 401);
      return json(await body(s));
    } catch (e) {
      if (e instanceof BisqueError) return json({ error: e.message, problems: e.problems }, 400);
      opts.onError?.(e);
      return json({ error: "the query failed" }, 500);
    }
  };
  return {
    async POST(req: Request): Promise<Response> {
      const text = await req.text();
      if (text.length > MAX_BODY_BYTES) return json({ error: "the request body is too large" }, 413);
      let input: unknown;
      try {
        input = JSON.parse(text);
      } catch {
        return json({ error: "the body is not JSON" }, 400);
      }
      return run(req, (s) => ("load" in s ? serveQuery(input, s) : serveSql(input, s)));
    },
    async GET(req: Request): Promise<Response> {
      const q = new URL(req.url).searchParams;
      const [resource, field] = [q.get("resource"), q.get("field")];
      if (!resource || !field) return json({ error: "pass resource and field" }, 400);
      return run(req, (s) => ("load" in s ? serveDistinct(resource, field, s) : serveSqlDistinct(resource, field, s)));
    },
  };
}
