import { PGlite } from "@electric-sql/pglite";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { type Db, migrate, pgDb } from "../src/db";

/** Postgres inside the process, for tests and local development. */
export async function pgliteDb(dir?: string): Promise<Db & { close(): Promise<void> }> {
  const pg = new PGlite(dir);
  const db: Db = {
    query: async <T>(text: string, params?: unknown[]) => (await pg.query<T>(text, params)).rows,
    tx: (run) => pg.transaction((t) => run({ query: async <T>(text: string, params?: unknown[]) => (await t.query<T>(text, params)).rows })) as never,
  };
  await migrate(db);
  return { ...db, close: () => pg.close() };
}

/** A schema of its own on a real server, dropped afterwards. */
export async function serverDb(url: string): Promise<Db & { close(): Promise<void> }> {
  const schema = `t_${randomBytes(6).toString("hex")}`;
  const admin = new Pool({ connectionString: url, max: 1 });
  await admin.query(`create schema ${schema}`);
  const pool = new Pool({ connectionString: url, max: 5, options: `-c search_path=${schema}` });
  const db = pgDb(pool);
  await migrate(db);
  return {
    ...db,
    async close() {
      await pool.end();
      await admin.query(`drop schema ${schema} cascade`);
      await admin.end();
    },
  };
}
