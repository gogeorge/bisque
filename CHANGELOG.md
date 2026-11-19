# Changelog

Every package shares one version. Bump it in `packages/*/package.json` whenever a host will vendor a new build: npm keys installed tarballs by version, so re-packing under the same number can leave a host running the old code.

## Unreleased

- **`@bisque/sql`.** Hosts whose data is in Postgres can answer the browser's queries with `serveSqlQuery` and `serveSqlDistinct` instead of `serveQuery`: one parameterised statement per query, a tenant filter on every touched resource (refused when empty, or `scope: "database"` for RLS), and a `tables` map for tables, views and host-written subqueries. Results match the in-memory executor, `match` resolution included; the tests check this on PGlite with a property test.
- **`runAutomation` takes `query`** in place of `load`, so a rule can run in the database too. `load` is now optional; a run with neither fails with an error state.
- **CI checks formatting** (`pnpm format:check`).

## 0.2.0

- **Automations.** Contracts can declare `automations` and mark intents `automate`. The conductor proposes rules with `propose_automation`, `@bisque/spec` validates, describes and runs them (`validateAutomation`, `describeAutomation`, `runAutomation`), and the composer shows them with a preview of today's matches.
- **Workflows.** An automation's `then` can be up to four steps: intents in order per row, then one message. A row that fails a step resumes there on the next run.
- **Owner alerts.** `runAutomation` returns an `alert` when a rule turns broken or fails three runs in a row.
- **Hardening from main:** rate limits and token budgets (`Limiter`), 429 and 503 answers with `Retry-After`, and the review fixes.
- **From the Canon integration:** theme proposals and `ThemeControls`, templates, Gemini and OpenAI providers with `fallbackProvider`, `serveQuery` and `remoteExecutor`, `staticRegistry`, `admit`, and `@bisque/next/conductor`.
- **`ProposalStore`** is `get`, `put(id, proposal, now)` and `delete`. Stores written against the canon-integration branch's `set` and `gc` need `put` instead.

## 0.1.0

The first build: contract, query IR, specs, the conductor, React components, the CLI and the agent kit.
