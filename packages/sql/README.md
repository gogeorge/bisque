# @bisquejs/sql

Runs query IR as one parameterised statement in the host's Postgres, MySQL or SQLite database.

Part of [Bisque](https://github.com/gogeorge/bisque): contract-bounded, end-user generative customization for embedded web apps. A host declares a
contract; its users ask for views and tools in plain language; a propose-only conductor returns a declarative spec that
runs on the user's data in the browser. The model never sees a record.

```bash
npm i @bisquejs/sql
```

For hosts whose data lives in a SQL database rather than in the browser's working set. The route answers the composer's
queries with one parameterised statement, in place of `serveQuery` from `@bisquejs/ir`:

```ts
import { serveSqlQuery } from "@bisquejs/sql";

const rows = await serveSqlQuery(await req.json(), {
  manifest,
  role: session.role,
  query: (text, values) => pool.query(text, values).then((r) => r.rows), // any Postgres driver
  tables: { invoices: "billing_invoices", expiring: { sql: "select * from lots where expires_at < now() + interval '30 days'" } },
  scope: () => ({ tenant_id: session.workspaceId }), // or "database" when RLS enforces it
});
```

Postgres is the default. For another database, say which:

```ts
// MySQL 8.0.17 or later, with mysql2. Keep mysql2's `query`, not `execute`.
{ dialect: "mysql", query: (text, values) => pool.query(text, values).then(([rows]) => rows) }
// SQLite 3.39 or later with math functions, such as better-sqlite3 or node:sqlite.
{ dialect: "sqlite", query: async (text, values) => db.prepare(text).all(...values) }
```

- **MySQL**: text compares exactly, although the usual collations ignore case and accents. `DATETIME` columns are taken to hold UTC.
- **SQLite**: dates are ISO text. `contains` ignores case for ASCII letters only.

Every touched resource gets the tenant filter, and an empty one is refused rather than run. `compileSql` returns the
statement and its values if you want to run or log it yourself, `runSql` executes a validated IR, and
`serveSqlDistinct` serves the shared-field values the composer offers. Results match the in-memory executor, `match`
resolution included; the tests check
that with a property test on PGlite, MySQL 8.4 and SQLite.

Every Bisque package shares one version; see the [changelog](https://github.com/gogeorge/bisque/blob/main/CHANGELOG.md). Documentation lives in
the [repository](https://github.com/gogeorge/bisque#readme).

MIT © Crasi
