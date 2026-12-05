# @crasi/bisque-sql

Runs query IR as parameterised Postgres on the host's server.

Part of [Bisque](https://github.com/gogeorge/bisque): contract-bounded, end-user generative customization for embedded web apps. A host declares a
contract; its users ask for views and tools in plain language; a propose-only conductor returns a declarative spec that
runs on the user's data in the browser. The model never sees a record.

```bash
npm i @crasi/bisque-sql
```

For hosts whose data lives in Postgres rather than in the browser's working set. The route answers the composer's
queries with one parameterised statement, in place of `serveQuery` from `@crasi/bisque-ir`:

```ts
import { serveSqlQuery } from "@crasi/bisque-sql";

const rows = await serveSqlQuery(await req.json(), {
  manifest,
  role: session.role,
  query: (text, values) => pool.query(text, values).then((r) => r.rows), // any Postgres driver
  tables: { invoices: "billing_invoices", expiring: { sql: "select * from lots where expires_at < now() + interval '30 days'" } },
  scope: () => ({ tenant_id: session.workspaceId }), // or "database" when RLS enforces it
});
```

Every touched resource gets the tenant filter, and an empty one is refused rather than run. `compileSql` returns the
statement and its values if you want to run or log it yourself, `runSql` executes a validated IR, and
`serveSqlDistinct` serves the shared-field values the composer offers. Results match the in-memory executor, `match`
resolution included; the tests check that on PGlite with a property test.

Every Bisque package shares one version; see the [changelog](https://github.com/gogeorge/bisque/blob/main/CHANGELOG.md). Documentation lives in
the [repository](https://github.com/gogeorge/bisque#readme).

MIT © Crasi
