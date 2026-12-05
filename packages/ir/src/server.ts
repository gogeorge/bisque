import { z } from "zod";
import { BisqueError, problem, type Role } from "@crasi/bisque-core";
import { canRead, sharedFieldKeys, type ContractManifest } from "@crasi/bisque-contract";
import { Value } from "./schema";
import { runIR, type QueryResult } from "./execute";
import { validateIR } from "./validate";
import type { Row } from "./schema";

/**
 * Running specs on the host's server, for hosts whose data does not live in
 * the browser (no client-held store, or no row-level security to lean on).
 * The browser sends the query, not a resource name and not a tenant; the
 * server re-validates it against the contract and the role it reads from
 * its own session, loads only what the query touches, and runs it.
 *
 * The rows still go only to the host's own page, never to the conductor:
 * custody (P1) is the same as for the in-memory executor.
 */
export type ServerQueryRequest = { ir: unknown; params?: Record<string, unknown>; today?: string };

export const ServerQueryRequestSchema = z
  .object({
    ir: z.unknown(),
    params: z.record(z.string().max(40), Value).optional(),
    today: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  })
  .strict();

export type ServerQueryOptions = {
  manifest: ContractManifest;
  /** From the host's session, never from the request. */
  role: Role;
  /**
   * Rows of one resource for the signed-in tenant, already scoped and capped
   * by the host. Called once per touched resource per query.
   */
  load: (resource: string) => Promise<Row[]>;
};

export async function serveQuery(input: unknown, opts: ServerQueryOptions): Promise<QueryResult> {
  const req = ServerQueryRequestSchema.safeParse(input);
  if (!req.success)
    throw new BisqueError(
      "bad query request",
      req.error.issues.map((i) => problem(i.path.join("."), "schema", i.message)),
    );
  const v = validateIR(req.data.ir, opts.manifest, { role: opts.role });
  if (!v.ok || !v.ir) throw new BisqueError("query rejected", v.problems);
  const loaded = new Map<string, Row[]>();
  await Promise.all(v.touched.map(async (r) => loaded.set(r, await opts.load(r))));
  return runIR(
    v.ir,
    (r) => {
      const rows = loaded.get(r);
      // validateIR bounds what is touched; anything else is a bug, not a read.
      if (!rows) throw new BisqueError(`resource ${r} was not loaded for this query`);
      return rows;
    },
    { manifest: opts.manifest, params: req.data.params, today: req.data.today },
  );
}

/** Distinct values of a field the contract marks `values: "share"`; refuses any other field. */
export async function serveDistinct(resource: unknown, field: unknown, opts: ServerQueryOptions): Promise<string[]> {
  const key = `${String(resource)}.${String(field)}`;
  if (typeof resource !== "string" || typeof field !== "string" || !sharedFieldKeys(opts.manifest).includes(key)) throw new BisqueError(`${key} is not a shared field`);
  if (!canRead(opts.manifest, opts.role, resource)) throw new BisqueError(`role ${opts.role} cannot read ${resource}`);
  const rows = await opts.load(resource);
  return [
    ...new Set(
      rows
        .map((r) => r[field])
        .filter((x) => x != null)
        .map(String),
    ),
  ].sort((a, b) => a.localeCompare(b));
}
