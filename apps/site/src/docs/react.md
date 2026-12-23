# React components

## The provider

```tsx
<BisqueProvider
  config={contract}
  executor={executor}
  store={store}
  conductor={conductor}
  intents={intents}
  navigation={navigation}
  identity={identity}
  theme={{ accent: "#2f7d4f", surface: "#ffffff", ink: "#1d2420", radius: "8px", font: "sans" }}
>
```

| Prop                             | Required | What it does                                                                                                  |
| -------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| `config`                         | Yes      | Your contract                                                                                                 |
| `executor`                       | Yes      | Runs queries on data in the browser                                                                           |
| `store`                          | Yes      | Where artifacts are saved                                                                                     |
| `identity`                       | Yes      | `{ tenant, user, role, locale, name? }`, or a function returning it. `name` is never sent to the conductor    |
| `conductor`                      | No       | Without it, saved views still render, but nobody can create new ones                                          |
| `intents`                        | No       | Your write functions, by intent name                                                                          |
| `navigation`                     | No       | Your screen-opening functions, by navigation name                                                             |
| `theme`                          | No       | Values for the contract's theme tokens. Values only, never CSS text                                           |
| `palette`                        | No       | Chart colors                                                                                                  |
| `today`                          | No       | Today's date for relative filters. Defaults to the real date                                                  |
| `page`                           | No       | The page path sent with prompts. Defaults to `location.pathname`                                              |
| `onThemeApply`, `onThemePreview` | No       | Turn on theme proposals. See [Themes and templates](/docs/themes)                                             |
| `onAutomationApply`              | No       | Turns on automation proposals, for contracts that declare `automations`. See [Automations](/docs/automations) |

Saved views keep working if the conductor is down, because only creating them depends on it.

## Slots, navigation and pages

```tsx
<BisqueSlot id="month.below-table" context={{ month }} />

<BisqueNav slot="nav.primary" current={currentId} onSelect={openArtifact} />
<BisquePage slot="nav.primary" id={currentId} context={{ month }} />
```

- **`BisqueSlot`** shows the saved views for a slot, plus a way to add one. Pass a value for each context key that the slot declares.
- **`BisqueNav`** lists a page slot's artifacts. Use `renderItem` to draw them with your own nav markup.
- **`BisquePage`** renders one artifact as a page.

Pass `renderers` to `BisqueSlot` or `BisquePage` to replace catalog components with your own, such as your existing chart library.

## Executors

An executor runs a spec's query. In this version it runs over data your app already holds in the browser:

```ts
import { memoryExecutor } from "{{scope}}/ir";

const executor = memoryExecutor(() => store, derived, { subscribe });
```

- **`() => store`** returns your working set, keyed by resource name.
- **`derived`** binds each derived resource to your app's own calculation.
- **`subscribe`** tells {{name}} when data changes, so open views re-run their queries.

If your data lives on your server instead, use `remoteExecutor`. The browser sends the query, and your route runs it with `serveQuery`, using the role from your own session:

```ts
// browser
import { remoteExecutor } from "{{scope}}/react";

const executor = remoteExecutor({
  query: (req) => fetch("/api/views/query", { method: "POST", body: JSON.stringify(req) }).then((r) => r.json()),
  distinct: (resource, field) => fetch(`/api/views/distinct?resource=${resource}&field=${field}`).then((r) => r.json()),
});

// server
import { serveQuery } from "{{scope}}/ir";

const result = await serveQuery(await req.json(), { manifest, role: session.role, load: (resource) => rowsFor(session, resource) });
```

`serveQuery` validates the query against the contract and the role, then loads only the resources it touches. Results are cached per query until you call `executor.invalidate()`, for example after a write. The rows go only to your page, never to the conductor.

### Data in a SQL database

`serveQuery` loads each touched resource whole and filters it in memory. If your data is in Postgres, MySQL or SQLite, `serveSqlQuery` takes the same request and runs it as one parameterised statement in your database instead:

```ts
import { serveSqlDistinct, serveSqlQuery } from "{{scope}}/sql";

const db = {
  query: (text, values) => pool.query(text, values).then((r) => r.rows), // node-postgres; any driver fits
  tables: { key_accounts: "crm.accounts", sales: { sql: "SELECT * FROM sales_with_prices" } },
  scope: () => ({ tenant_id: session.tenantId }), // from your session, applied to every touched resource
};

const result = await serveSqlQuery(await req.json(), { ...db, manifest, role: session.role });
const values = await serveSqlDistinct(resource, field, { ...db, manifest, role: session.role });
```

- **Same answers.** Rows, totals, truncation and `match` resolution are what `serveQuery` returns over the same rows. The tests check this against the in-memory executor on Postgres, MySQL and SQLite.
- **Which database.** Postgres is the default. Add `dialect: "mysql"` (8.0.17 or later) or `dialect: "sqlite"` (3.39 or later) to `db` for the others. On MySQL, `DATETIME` columns are taken to hold UTC. On SQLite, `contains` ignores case for ASCII letters only.
- **Values are always parameters.** Table and column names come from your contract and your `tables` map, and are quoted. Nothing the model or the browser writes reaches the statement text.
- **Tenancy fails closed.** `scope` returns the tenant filter for each resource, and an empty filter is refused. Pass `scope: "database"` only when row-level security, or a schema or connection per tenant, already limits what the connection can read.
- **Tables.** A resource reads the table of its own name unless `tables` names another table or view, or gives a subquery. Derived resources need one of these. Rename columns in a view; the query uses the contract's field names.
- **Dates** come back as `YYYY-MM-DD` text, and `numeric` and `bigint` come back as numbers.

## Surfaces and extension points

If your contract declares [surfaces or extension points](/docs/contract#your-own-screens), you keep drawing your screen and ask {{name}} what the user changed:

```tsx
const items = useSurface("nav.main"); // [{ id, label, original, hidden }] in the user's order
const { columns, tone } = useExtension("invoices.extra"); // columns: [{ id, title, value(row), text(row) }]

<BisqueCustomize target="nav.main" />; // the "Customize" button and the changes in force
```

Pass `useExtension` rows that use the contract's field names. A row without a field the change reads gets an empty cell. `tone(row)` returns `"bad"`, `"warn"`, `"good"` or nothing, and your styles decide what each looks like.

While a proposal is open, both hooks show it as if it were applied, so people see the change on your real screen before they accept it.

## Artifact stores

```ts
import { localStorageArtifactStore, memoryArtifactStore, supabaseArtifactStore } from "{{scope}}/react";
```

- **`supabaseArtifactStore(client)`** uses the table from the migration `init` generates, with row-level security. Use this in production.
- **`localStorageArtifactStore()`** is for prototypes and demos.
- **`memoryArtifactStore()`** is for tests.

To use another database, implement `ArtifactStore`. Saving is compare-and-set: if another tab saved first, the save fails with `RevisionConflict`, and the user is told their version wasn't kept.

## Intents

Keep writes in shared functions, called by both your own components and the intent:

```ts
export async function addNote(input, ctx) {
  // the same code your component ran
  return { id, undo: () => removeNote(id) };
}
```

Pass them as `intents={{ "note.add": addNote }}`. Arguments are checked against the contract's schema before your function runs. Returning `undo` makes the toast offer it.

## Theming

Map your design tokens to the contract's `theme` and pass the values to the provider. Specs can't carry CSS, URLs or HTML, so views can only be styled through these tokens.
