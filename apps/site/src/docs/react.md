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
| `onFeedback`                     | No       | Shows 👍/👎 on the composer's replies and hands you each rating. Ratings never go to the conductor            |

Saved views keep working if the conductor is down, because only creating them depends on it.

## The composer

The composer is the side sheet where users ask for views. Beyond sending a prompt, it offers:

- **Stop** while the assistant works. The request is abandoned and the prompt goes back into the box.
- **Edit** on the last prompt, which removes it and its reply from the conversation so it can be sent again.
- **Try again** after a failure. When the conductor's rate limit is hit, the button counts down until the limit allows another request.
- **New conversation**, which starts over with no earlier turns sent.
- **Copy** on answers, which are formatted as paragraphs, lists, bold and code. They are never HTML, and URLs stay plain text.
- **↑ and ↓** in an empty box to recall earlier prompts. An unsent draft survives closing the sheet, in that browser tab.
- **What was sent to the assistant**, a list built from the last request itself: the message, the page context, how many shared names went along, and whether a view was being revised. It never includes records, because views run on them in the browser.

A custom `ConductorClient` can take `{ signal }` as a second argument to `propose`, so Stop cancels the request. It can also implement `forget()` to drop a cached session token when the signed-in user changes.

## Personalisation

Each user's settings live in a `PreferenceStore`: by default this browser's localStorage, per tenant and user. Pass `preferences` to keep them with the account instead. Every key has a schema, so a value is checked when it is written and again when it is read.

- **Their views.** Pin, reorder, narrow and fold the views in a slot, from each view's menu. This is an arrangement, not a revision, so the views and everyone else's order stay as they are.
- **The assistant.** In the composer's settings, users write standing instructions ("use pieces, not RON") and keep saved prompts. Pass `glossary` and `onGlossaryChange` to let workspace admins define terms. Both travel with prompts, labelled as preferences the contract still overrides, and both appear under "What was sent to the assistant".
- **Display.** Compact density, larger text, reduced motion and a colour-blind-safe chart palette, for Bisque's own chrome only. `DisplaySettings` shows the controls, also found in the composer's settings.
- **Your screens, if you opt in.** These hooks keep the choices and you render your own markup:
  - `usePersonalNav(listId, items)` (and `NavCustomizer`) hides, reorders and renames menu entries.
  - `useTableColumns(tableId, columns)` and `sortRows` choose, order and sort a table's columns.
  - `useSavedFilters(listId, resource)` keeps filters on a list as query conditions. They are validated against the contract and the user's role when saved and when applied, so one that stops fitting stops applying.
  - `useDefault(name, fallback)` keeps a default such as the landing page.

None of this reaches the conductor except the assistant's instructions and glossary.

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
import { httpQueryTransport, remoteExecutor } from "{{scope}}/react";

const executor = remoteExecutor(httpQueryTransport("/api/views/query"));

// server: app/api/views/query/route.ts
import { createQueryRoute } from "{{scope}}/next/query";

export const { POST, GET } = createQueryRoute(async (req) => {
  const session = await getSession(req);
  return session ? { manifest, role: session.role, load: (resource) => rowsFor(session, resource) } : null;
});
```

The route answers 401 without a session, 400 with the validator's problems for a refused query, and a bare 500 for anything else, so database errors never reach the browser. Outside Next.js, call `serveQuery` from your own handler.

`serveQuery` validates the query against the contract and the role, then loads only the resources it touches. Results are cached per query until you call `executor.invalidate()`, for example after a write. The rows go only to your page, never to the conductor.

### Running queries in your database

`serveQuery` loads whole resources into memory, which suits a few thousand rows. For more, `serveSql` compiles the query to one parameterized `SELECT` and runs it in Postgres or SQLite:

```ts
import { serveSql, serveSqlDistinct, scopedTable } from "{{scope}}/ir";

const result = await serveSql(await req.json(), {
  manifest,
  role: session.role,
  // Each resource's rows for this tenant. A view or a subquery works too: sql`select … where org_id = ${session.org}`.
  from: (resource) => scopedTable(resource, { tenant_id: session.tenant }),
  query: (text, values) => pool.query(text, values).then((r) => r.rows),
});
```

- **Values are always bind parameters.** Names in the SQL are only those the contract declares, quoted. The tenant comes from your `from`, never from the request.
- **Columns are the contract's field names.** Map other names, and derived resources, with a view or with a subquery in `from`.
- **Results match the in-memory executor's**, except that text sorts by your database's collation, rows tied on every sort key may come in another order, and dates compare as dates. Run the session in UTC.
- **`dialect: "sqlite"`** switches the placeholders and the null-safe comparison. The default is `"postgres"`.
- **With `createQueryRoute`**, return `{ manifest, role, from, query }` from the session reader instead of `load`, and the same route runs `serveSql`.

## Artifact stores

```ts
import { localStorageArtifactStore, memoryArtifactStore, supabaseArtifactStore } from "{{scope}}/react";
```

- **`supabaseArtifactStore(client)`** uses the table from the migration `init` generates, with row-level security. Use this in production.
  - **Set the tenant.** The migration's `{{artifactsTable}}_tenant()` function decides whose workspace a user belongs to. By default it reads `app_metadata.tenant` from the user's JWT, and a user without one is a tenant of their own. Replace its body with your own lookup, such as a memberships table, and make your token route return the same tenant.
  - **Set up before 0.3?** Those policies didn't check the tenant. Run `{{cli}} init` again: it writes a migration that replaces them. `{{cli}} check` fails until it is in place.
  - **What the policies allow.** Users read their own artifacts and their tenant's workspace ones, never another tenant's. Content only changes as a new revision. Only the owner archives an artifact, and anyone else may only hide it for themselves.
- **`localStorageArtifactStore()`** is for prototypes and demos.
- **`memoryArtifactStore()`** is for tests.

To use another database, implement `ArtifactStore`. Saving is compare-and-set: if another tab saved first, the save fails with `RevisionConflict`, and the user is told their version wasn't kept.

## Workspace templates

```tsx
import { BisqueTemplates, supabaseTemplateStore } from "{{scope}}/react";

<BisqueProvider templates={supabaseTemplateStore(supabase)} onTemplateEvent={notify} …>
```

Passing `templates` turns the feature on. Without it, there is no **Publish as template…** and no gallery.

- **Publishing.** The owner of a view picks **Publish as template…** from its menu. The panel lists every title, label and filter value the template carries, since those can name your customers. A member's view waits for a workspace admin. An admin's view is published at once. What is published is a snapshot. Sending the view again replaces a request still waiting, and once approved it takes the place of the version in the gallery.
- **Reviewing.** Workspace admins are the roles your contract marks `workspace: true`, or `owner` and `admin` by default. `<BisqueTemplates />` shows them what waits for review. They can preview each request on their own data, approve it, or reject it with a reason the author reads. Approval checks the template against the contract as it is now. `useTemplates()` returns the counts, for a badge in your own navigation.
- **Adding.** Everyone in the workspace sees approved templates in `<BisqueTemplates />`, and in a **From templates** button in each slot they fit. Adding one saves a private view for the user, validated with their own role, without the author's conversation. A template that needs reads or actions the user's role lacks is shown but can't be added. This works without a conductor.
- **Telling people.** `onTemplateEvent` receives each submission, decision and withdrawal, so you can email the admins or the author your own way.
- **`supabaseTemplateStore(client)`** uses the `{{templatesTable}}` table from `{{cli}} init`'s migration. Its policies give the same rules as the UI:
  - Everyone in a tenant reads published templates. Authors read their own requests. Admins read every request.
  - A member can only send a request. Only an admin can approve, reject or publish directly.
  - The author can withdraw their template, and an admin can unpublish one.
  - Content never changes after it is sent, every change is stamped with who made it, and nothing is deleted.
  - Replace the body of `{{templatesTable}}_admin()` if your roles aren't in the JWT's `app_metadata.role`.
- **`localStorageTemplateStore()`** and **`memoryTemplateStore()`** are for demos and tests. To use another database, implement `TemplateStore`. Its `setStatus` is compare-and-set, so if two admins review the same request, the second gets `TemplateConflict`.

## Showing views in A2UI renderers

[A2UI](https://a2ui.org) is Google's open format for agent interfaces: JSON that names components from a catalog, drawn by the client with its own widgets. `exportA2UI` turns a saved view into an A2UI surface, so an A2UI client, such as an agent's chat or a mobile app, can show it.

```ts
import { a2uiActionToCalls, exportA2UI } from "{{scope}}/spec";

const surface = await exportA2UI(artifact.draft, { manifest, role, executor, params, today, locale, artifactId: artifact.id });
if (surface.ok) send(surface.messages); // createSurface + updateComponents

// Later, when the renderer reports a press:
const r = a2uiActionToCalls(press, { draft: artifact.draft, artifactId: artifact.id, rows: surface.rows, params, today });
if (r.ok) await runIntent({ artifactId: artifact.id, acts: r.acts, intent: r.intent, calls: r.calls });
```

- **The query runs in your app.** The view is validated with the user's role first, and the surface carries results, never the query.
- **The rows go to the renderer.** Send a surface only to a renderer you trust as you trust your own pages. If a model can read that conversation, it can read those rows.
- **Presses carry a name and a row key, nothing else trusted.** `a2uiActionToCalls` checks the view and the row against your own rows. It builds the arguments from them and from the view's args, and keeps typed values in their declared bounds. Your intent runner still checks the schema, the role and confirm.
- **What maps to what.** A number becomes text with its comparison and target. A table becomes a list of rows. Forms become text, date and choice fields with a submit button. Action tables get a button per row. Charts aren't in the basic catalog, so they become a table of their data, or go to your own catalog with `charts: { component, catalogId }`.
- **Unverified format.** This was written from secondary descriptions of A2UI v1.0, not the specification text. Every guess about the message envelope, the binding syntax, action shape, property names and catalog id is in `A2UI_WIRE`. Override any part with the `wire` option if your renderer expects something else.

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
