# Changelog

Every package shares one version. Bump it in `packages/*/package.json` whenever a host will vendor a new build: npm keys installed tarballs by version, so re-packing under the same number can leave a host running the old code.

## 0.6.0

- **Model options.** `BISQUE_MODEL` (and `AnthropicProvider`'s `model`) takes `haiku`, `sonnet`, `opus` or `fable`, one per price, as well as any model id. `MODEL_OPTIONS`, `resolveModel` and `modelCost` in `@bisquejs/core`. The default is now `claude-opus-5-6`, which needs 30-day data retention at Anthropic; hosts that promised zero retention should set `claude-opus-5-5`.
- **Aggregate-only fields.** `disclose: { salary: "aggregate" }` and `discloseOver: { min, per }` on a resource: the field may only be a sum, average or count over a minimum number of records. Enforced by the validator, the in-memory executor and `@bisquejs/sql`; listed on the review sheet.
- **Patches to the host's own screens (L2).** Contracts may declare `surfaces` (lists whose items users hide, rename or reorder) and use `extensionPoints` (a computed number, label or tone per row of a host table). `propose_patch` in the conductor; `PatchDraft`, `validatePatchDraft`, `describePatchDraft` in `@bisquejs/spec`; `useSurface`, `useExtension` and `BisqueCustomize` in `@bisquejs/react`; checked by `bisque check`, listed on the review sheet.
- Breaking for code that reads artifacts: `Artifact.draft` may also be a `PatchDraft`. Tell the layers apart by `draft.kind`; `draftTitle` works for all three.
- **`@bisquejs/sql` runs on MySQL and SQLite** with `dialect: "mysql"` or `"sqlite"`, tested on real servers against the in-memory executor. Postgres statements return what they did.
- **The hosted service** (`apps/hosted`, private): real accounts with email confirmation, teams with roles, app keys encrypted at rest, one conductor for many apps, plan limits, and Stripe checkout, customer portal and usage-based charges, on Postgres. The site built with `VITE_BISQUE_HOSTED=1` is its dashboard; without it, the site stays the simulated preview.
- **`@bisquejs/conductor`**: a registry may look apps up asynchronously and answer `allowsOrigin` itself, and `modelFor` picks the model per app.
- The nightly corpus shows as skipped, with a warning, while the repository has no API key, and can run on a chosen model.
- Updated Vite, Hono and `@hono/node-server` past published vulnerabilities.

## 0.5.0

- **Bisque Turbo** (L3 code artifacts; see the README's "Bisque Turbo"). Any user can turn it on for a chat by typing `/turbo` in the composer (`/turbo off` turns it off), in every app and every slot that takes views or pages, with no contract change. Contracts that cannot allow WebAssembly say `turbo: false`; `canTurbo(manifest)` and `slotTakesCode` in `@bisquejs/contract`. The conductor gains `propose_code`, accepted only for requests with `turbo: true` (the code guide is sent only then), and a repair turn driven by code diagnostics (phase, error kind, line; the compiler's message only for syntax errors).
- **`@bisquejs/turbo`** (new): runs code in QuickJS-wasm with no network, DOM, timers or storage. Queries are validated like a spec's, writes go through the host's intent runner only after a real user gesture, and what the code draws is sanitized into a contained shadow root. 1 s per entry, 32 MB, 20 queries per turn, 5,000 nodes.
- **`@bisquejs/spec`**: `CodeDraft`, `validateCodeDraft`, `describeCodeDraft`, `CodeDiagnostics`, `TURBO_GUIDE`; `Artifact.draft` and the wire protocol take `AnyDraft` (`Draft | CodeDraft`), and `ProposeResponse` gains `type: "code"`.
- **`@bisquejs/react`**: `TurboView`; the composer takes `/turbo` and shows when Turbo is on, a code proposal card with a preview and the source, and sends code diagnostics; saved code artifacts are marked "Turbo · code" and can show their source.
- **`@bisquejs/next`**: `bisqueCsp()` adds `'wasm-unsafe-eval'` to `script-src` unless given `turbo: false`; `mergeCsp` seeds a directive it adds to from `default-src`, and adds no `script-src` to a policy that leaves scripts unrestricted.
- **`bisque check`** validates code artifacts as they are, with no `renamedFrom` migration, and, when the contract renamed fields, warns that code artifacts need a look by hand.
- The 4caster stand-in proposes a product leaderboard written as code in Turbo chats; its contract needed no change.
- Breaking for code that reads artifacts: `Artifact.draft` may be a `CodeDraft`; use `isCodeDraft` and `draftTitle`.

## 0.4.0

- **Boards.** A spec's body can be `component: "board"`: up to 8 cards (views, `metrics`, `series`) on one page with shared params, at most 12 queries. The conductor proposes one for multi-part requests and calculators; `describeDraft` and `diffDrafts` describe them card by card. Boards take no diagnostics.
- **Formulas** (`Expr`, `checkExpr`, `evalExpr`, `describeExpr`): a small arithmetic AST over columns and params, bounded in depth and size, with empty results instead of `Infinity`.
- **What-if calculators.** `metrics` and `series` cards, and number params (`control: "number"`), compute in the browser from the user's inputs; nothing is sent or saved.
- **Views:** `derive`, `combine` (up to two extra queries merged on key columns), `highlight` (`bad`/`warn`/`good` tones on fixed classes). `runView` and `toneOf` in `@bisquejs/spec`; `useViewRun` in `@bisquejs/react`. Bar charts handle negative values.
- **Query IR:** `bucket` for dates (day to year) and a `where` per measure, in the in-memory executor and in `@bisquejs/sql` (`date_trunc`, `FILTER`).
- **Gaps:** a board names what it could not build, with a reason from a fixed list; the host words it.
- **`examples/finance-fixture`**: an invoicing contract and the CFO early-warning board.
- **Analysis parts** (see the README's "Analysis parts"): `any`/`all` condition groups and `contains`/`notContains` in the IR; `having`; `percentile` and `stddev` measures; window columns (`prev`, `next`, `shift`, `running`, `moving`, `rank`, `share`, `trend`) and `cases` labels in `derive`; `steps` (`derive`, `filter`, `group`, `sort`, `top` with `rest`, `forecast`); `date`, `dateRange`, `text` and `pick` params, `select` options `from` a query, optional params and `part`; `onClick.set` (click-to-filter); `highlight` rules with `when`; `pie`, `scatter`, `heatmap`, `funnel`, `waterfall` and `gauge`; board `tabs`; metrics `from` the data. All run the same in memory and in `@bisquejs/sql` where they are part of the query.
- **Exports.** Contracts may declare `exports: { csv?, print?, roles? }`; `canExport` in `@bisquejs/contract`.
- **Page reports.** Automations take `combine`, `derive` and `steps` on their own query, and `sections`: up to 7 more parts of a page in the same message (`AutomationMessage.sections`). `reportFromBoard(draft, manifest, { role, schedule, channel })` turns a saved page into one, as the page opens (empty optional inputs drop out, other inputs take their defaults; calculator cards and cards that still need inputs are listed in `skipped`). The page menu has "Send me this every Monday" when the host takes automations.
- **Forecasts.** The `forecast` step takes `method` (`auto`, `linear`, `trend`, `seasonal`), `season` and `range`. `auto` chooses between a straight line, Holt's damped trend and additive Holt-Winters by holding back the latest periods; each forecast gets `<col>_low` / `<col>_high` (80% by default). `forecastSeries` and `forecastAlong` are exported. Line and area charts draw forecasts dashed with the range shaded and a note on the method and its error. Forecast steps now add range columns unless `range: 0`.
- **Exports are on by default** for every role. A contract turns them off with `exports: { csv: false, print: false }` or limits them with `roles`; only such a contract carries an `exports` block in its manifest. (Earlier in this release they were off unless declared.)
- The finance fixture declares automations (an `email` channel).
- Automation cards include a `having` threshold; query descriptions join filters with "and" and name the resource a total is taken over.
- **`examples/finance-fixture`** adds `analysisDraft`; the 4caster stand-in adds `salesTrendsDraft`.
- Breaking for code that reads specs: `derive` items are a union (formula, `window`, `cases`); `highlight` rules may be `{ when, tone }`; `onClick` may be `{ set, value }`; a `select` param's `options` is optional (it may have `from`); IR `where` items may be groups (use `isLeaf`, `condLeaves`, `mapLeaves`). Boards allow 8 cards and 12 queries per tab rather than per board.
- `Draft.body` is now `Body` (`Spec` or `BoardSpec`); use `isBoard`, `isView` and `viewsOf` where code assumed a single view.

## 0.3.0

- **Published on npm.** The packages are public under the [`@bisquejs`](https://www.npmjs.com/org/bisquejs) scope: `@bisque/core` is now `@bisquejs/core`, `@bisque/react` is `@bisquejs/react`, and so on for all ten. Hosts install them as ordinary dependencies instead of vendoring `out/*.tgz`. Update every import and the `@bisque/*` entries in `package.json`; nothing else about the packages changed. (0.3.0 went out briefly under a `@crasi/bisque-*` scope, now deprecated; the code is the same.)
- **`pkg()`** in `@bisquejs/core` spells a package name or subpath: `pkg("next/server")` is `@bisquejs/next/server`. Everything that generates an import — the CLI's templates, the dashboard's snippets, the docs — goes through it, so a future rename stays mechanical (D5): `PRODUCT.scope` is the only line that names the scope.
- **MIT licence**, and a README per package, both carried in every tarball.
- **`@bisquejs/sql`.** Hosts whose data is in Postgres can answer the browser's queries with `serveSqlQuery` and `serveSqlDistinct` instead of `serveQuery`: one parameterised statement per query, a tenant filter on every touched resource (refused when empty, or `scope: "database"` for RLS), and a `tables` map for tables, views and host-written subqueries. Results match the in-memory executor, `match` resolution included; the tests check this on PGlite with a property test.
- **`runAutomation` takes `query`** in place of `load`, so a rule can run in the database too. `load` is now optional; a run with neither fails with an error state.
- **CI checks formatting** (`pnpm format:check`).

## 0.2.0

- **Automations.** Contracts can declare `automations` and mark intents `automate`. The conductor proposes rules with `propose_automation`, `@bisquejs/spec` validates, describes and runs them (`validateAutomation`, `describeAutomation`, `runAutomation`), and the composer shows them with a preview of today's matches.
- **Workflows.** An automation's `then` can be up to four steps: intents in order per row, then one message. A row that fails a step resumes there on the next run.
- **Owner alerts.** `runAutomation` returns an `alert` when a rule turns broken or fails three runs in a row.
- **Hardening from main:** rate limits and token budgets (`Limiter`), 429 and 503 answers with `Retry-After`, and the review fixes.
- **From the Canon integration:** theme proposals and `ThemeControls`, templates, Gemini and OpenAI providers with `fallbackProvider`, `serveQuery` and `remoteExecutor`, `staticRegistry`, `admit`, and `@bisquejs/next/conductor`.
- **`ProposalStore`** is `get`, `put(id, proposal, now)` and `delete`. Stores written against the canon-integration branch's `set` and `gc` need `put` instead.

## 0.1.0

The first build: contract, query IR, specs, the conductor, React components, the CLI and the agent kit.
