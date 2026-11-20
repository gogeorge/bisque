# Changelog

Every package shares one version. Bump it in `packages/*/package.json` whenever a host will vendor a new build: npm keys installed tarballs by version, so re-packing under the same number can leave a host running the old code.

## Unreleased

- **One line of development.** The work on `main` (a hosted demo, homepage copy, the working paper) and the 0.3.0 line are merged. `@bisque/sql` is gone: `serveSql` in `@bisque/ir` does what it did, for Postgres and SQLite.
- **`serveSql` tested on a real PostgreSQL.** `packages/ir/test/sql-postgres.test.ts` runs the reference drafts, edge cases and a property test over random grouped queries in PGlite, with two tenants that share every id, and compares each result with the in-memory executor's. Until now only SQLite ran; Postgres was checked as SQL text.
- **Hosted demo.** The website serves the full demo at `/demo/` as a static build: `vite build --mode hosted` runs the conductor, with the scripted stand-in, and the token route inside the page. The demo's browser tests run against both builds.
- **The paper** lives in `research/`, with its build (`research/build.sh`) and the generators for its architecture appendix.
- A type error in `packages/react/test/polish.test.tsx` (a spread of a value cast to `never`) no longer fails `pnpm typecheck`.

## 0.3.0

- **`serveSql`** runs a query in Postgres or SQLite instead of loading whole resources: `compileSql` turns a validated IR into one parameterized `SELECT`, and the host's `from(resource)` supplies each resource's tenant-scoped rows with the `sql` tag (`scopedTable` for a plain table). Results equal the in-memory executor's; `serveSqlDistinct` serves shared values.
- **`createQueryRoute`** (`@bisque/next/query`) is the route `remoteExecutor` calls, over `serveQuery` or `serveSql`, and `httpQueryTransport` (`@bisque/react`) is its browser half. Refusals are 400s with the validator's problems; other failures are bare 500s.
- **Automations in the database.** `runAutomation` takes `query` instead of `load`, so a rule's query can run through `serveSql`.
- **Shared conductor storage.** `kvRegistry`, `kvProposals` and `kvLimiter` keep contracts, open proposals and limit counts in any `KeyValue`; `redisRestKv` speaks the Redis REST API of Upstash and Vercel's Redis integration. Both entry points use it when `BISQUE_REDIS_REST_URL` and `_TOKEN` (or `UPSTASH_REDIS_REST_*`, `KV_REST_API_*`) are set.
- **Key rotation.** An app's `previousSecretKeys` (`BISQUE_PREVIOUS_SECRET_KEYS`) still verify tokens and pushes. `pushKey` (`BISQUE_PUSH_KEY`), when set, becomes the only key `bisque push` accepts, and the CLI sends it.
- **Token claims are checked.** `verifyToken` refuses non-HS256 headers, missing or empty `app`, `tenant`, `sub` and `role`, and tokens issued more than a minute ahead. It takes a list of secrets. A new `"claims"` error joins `malformed`, `signature` and `expired`.
- **Personal and practical.** Calculated columns (`compute`: ratio, share, running total, change, % change). Targets on charts and numbers. Entry forms that call a declared intent. Per-user preferences (`PreferenceStore`, `usePreference`) with pin, reorder, narrow and fold in each slot. Version history with restore, CSV (formula-safe) and SVG downloads. Standing instructions, saved prompts and a workspace glossary for the assistant (`instructions` and `glossary` in the protocol). Display settings with a colour-blind palette. Hooks to personalise the host's own menu, table columns, saved filters and defaults. Automations can be paused and snoozed, keep their latest runs, and can be made from a saved view (`automationFromView`, Subscribe…).
- **Large hosts.**
  - **Shared values.** At most 200 per field per request, the names the user mentioned first, ranked by how rare each word is. Before, a tenant with over 500 names in a shared field got a 400 on every request.
  - **The reference.** It's scoped to the user's role. Past `referenceBudget` (48,000 characters by default), it's focused on the request: matching tables in full (with their reference neighbours, and the draft's reads), the rest by name (`focusResources`). The system prompt is now three cache blocks: instructions, reference, shared values.
  - **Token counts.** They mean the same for every provider: OpenAI's and Gemini's cached tokens are no longer counted as input too.
  - **Per-tenant limits.** `memoryLimiter` and `kvLimiter` take a function of the token's claims, and the standalone conductor reads `BISQUE_TENANT_LIMITS`.
  - **Artifact listing.** `supabaseArtifactStore` lists views without their prompt history. Revising and duplicating read it with `get`, and a save of a listed view keeps the stored history.
- **A2UI export.** `exportA2UI` validates a saved view with the user's role, runs its query in the host, and returns an A2UI surface (`createSurface`, `updateComponents`). `a2uiActionToCalls` turns a press back into intent calls built from the host's own rows. It was written from secondary descriptions of A2UI v1.0, and every format guess is in `A2UI_WIRE` so it can be overridden. The number formatter moved to `@bisque/spec` (`@bisque/react` re-exports it).
- **Metrics.** Contracts declare `metrics`: named numbers defined once (an aggregate of a field, optionally over filtered rows, or a ratio of two). Queries use them as `{ metric, as }`. The validator and every executor expand them the same way (`expandMetrics`), the model's reference lists them, the review sheet shows each definition, and cards say "as the app defines it". Underneath, a measure can take its own `where` (filtered aggregates, as `case when` in SQL).
- **Worth checking.** Descriptions gain `checks`, which the proposal card shows. They name the number a view adds up and the ones it doesn't, the date that picks the period when there's another, and a number worked out by hand where the app defines its own. These come from code, not the model.
- **Correct answers, measured.** Corpus cases can carry a reference query. The harness runs it next to the proposal on the same data and scores H2 by execution accuracy (same values; names, order and extra columns ignored). CI requires the stand-in to answer every reference case correctly, and a test proves a plausible wrong number is caught.
- **Shared values as data.** Each shared value reaches the model as a JSON string, with control characters removed, under a note that it's data. A record named to look like a prompt line can no longer add one.
- **Workspace templates.** Members publish a view as a template, and workspace admins approve or reject it (with a reason) before the workspace sees it. An admin's own view is published at once. `templates` on the provider (`TemplateStore`: memory, localStorage, Supabase) and `onTemplateEvent` for the host's notifications. `<BisqueTemplates />` shows the gallery and the review queue, each slot gets **From templates**, and `useTemplates()` gives the counts. `bisque init` writes the `bisque_templates` migration. Its policies and a guard trigger allow only the review transitions, are tested against Postgres when `BISQUE_PG_URL` is set, and CI sets it.
- **Compared with the previous period.** `kpi` and `stats` take `compare: { field, by, better? }`. The host reruns the query with the filter on `field` moved back one day, week, month, quarter or year (`previousPeriod`, `shiftDate` in `@bisque/ir`) and shows the change and the earlier value. Renderers get the earlier rows as `previous`. A filter value that isn't a date shows no comparison rather than a wrong one.
- **More to make.** Pie and donut, scatter, heatmap and `stats` (several headline numbers) join the catalog. Queries take `bucket` to group by the day, week, month, quarter or year of a date, in memory and in `serveSql`. Table columns take `highlight` rules (good, bad, warn) and `bar`, tables `totals`, and every spec an optional `caption`. Adjust switches between compatible components, the new ones included. Users can rename their own views and duplicate any view they can see, without the assistant; both are validated with their role and saved as revisions.
- **A better composer.** Stop, edit the last prompt, try again (with a countdown when rate-limited), new conversation, copy, formatted answers that are never HTML, ↑/↓ prompt recall, drafts kept per slot, a growing input, a typing indicator with elapsed time, "jump to latest", a character count near the limit, and "What was sent to the assistant", listed from the request itself. `onFeedback` on the provider adds 👍/👎 ratings that go to the host only. `ConductorClient.propose` takes `{ signal }`, and errors carry `retryAfterSeconds`.
- **Fixes from a review.**
  - **Row-level security** in the generated artifacts migration now scopes every policy to the tenant (`bisque_artifacts_tenant()`), and updates can no longer rewrite a revision or move an artifact between tenants. For projects set up earlier, `bisque init` writes an upgrade migration, and `bisque check` fails until it exists.
  - **Names on `Object.prototype`** (`constructor`, `toString`) no longer crash validators or pass as declared resources, fields, slots, channels or intents (`own()` in `@bisque/core`).
  - **`push` validates the manifest** (`validateManifest`) and answers 422 with problems.
  - **Automations never run an intent twice** when a handler throws or the message fails after the intents ran.
  - **The composer** clips history turns to the protocol's limit, menu actions report failures, and the session token is dropped when the signed-in user changes (`ConductorClient.forget`).
  - **Queries:** a comparison takes one value (lists only with `in`/`notIn`); the in-memory executor reads number fields that arrive as strings as numbers; `remoteExecutor` caches by full query text.
  - **`mintBisqueToken`** refuses an empty tenant, user or role.
- **Internal:** the renderer catalog and the composer are split into smaller modules (public names unchanged); CI checks formatting.

## 0.2.0

- **Automations.** Contracts can declare `automations` and mark intents `automate`. The conductor proposes rules with `propose_automation`, `@bisque/spec` validates, describes and runs them (`validateAutomation`, `describeAutomation`, `runAutomation`), and the composer shows them with a preview of today's matches.
- **Workflows.** An automation's `then` can be up to four steps: intents in order per row, then one message. A row that fails a step resumes there on the next run.
- **Owner alerts.** `runAutomation` returns an `alert` when a rule turns broken or fails three runs in a row.
- **Hardening from main:** rate limits and token budgets (`Limiter`), 429 and 503 answers with `Retry-After`, and the review fixes.
- **From the Canon integration:** theme proposals and `ThemeControls`, templates, Gemini and OpenAI providers with `fallbackProvider`, `serveQuery` and `remoteExecutor`, `staticRegistry`, `admit`, and `@bisque/next/conductor`.
- **`ProposalStore`** is `get`, `put(id, proposal, now)` and `delete`. Stores written against the canon-integration branch's `set` and `gc` need `put` instead.

## 0.1.0

The first build: contract, query IR, specs, the conductor, React components, the CLI and the agent kit.
