# Changelog

Every package shares one version. Bump it in `packages/*/package.json` whenever a host will vendor a new build: npm keys installed tarballs by version, so re-packing under the same number can leave a host running the old code.

## 0.6.0

Bisque Turbo grows past one box: code can remember, change the host's own screens, and work across the app (see the README's "Beyond one box").

- **Memory**: `bisque.store` keeps up to 64 KB of JSON per artifact and user. `ArtifactStore` gains optional `getMemory`/`setMemory`, which `memoryArtifactStore` and `localStorageArtifactStore` implement; without them the provider uses `localStorage`.
- **Add-ons**: `placement.slot: "@addon"` (`ADDON_SLOT`, `isAddon`). The provider runs them in the background. New hooks and components:
  - `useBisqueHook(point, rows)` for extension points;
  - `useBisqueLayout(id)` for layouts;
  - `useBisqueCommands()` and `<BisqueCommandPalette />` (⌘K, plus each command's own shortcut, except reserved keys);
  - a host dialog for `bisque.open()`;
  - `useBisqueAddons()`.

  `canTurbo` is also true for an app whose only place for code is an extension point or a layout.
- **Contract**:
  - `extensionPoints` take `label` and `fields`;
  - new `layouts` with sections, some of them required;
  - `checkHookValue`, `checkLayout` and `parseReturns`;
  - the reference lists hooks and layouts.

  The 4caster fixture is now at 1.5.0, with labelled, typed extension points and a `page.month` layout.
- **Code drafts**: `manifest.provides`, whose parts are `hooks`, `layouts`, `context`, `files` and `exports`. It is validated against the contract and role, and described on the card along with the memory line. There are new problem codes `unknown_hook` and `unknown_layout`, and the code phase `hook`.
- **Runtime** (`@bisquejs/turbo`):
  - timers (`every`, `after`, `clear`, paused when off screen);
  - `emit`, `pickFile` (`chooseFile`, `readTurboFile`, `parseDelimited`), `download`, `copy`, `print` and `open`;
  - `actAll`;
  - `hook`, `layout`, `meta` and `runCommand` entry points;
  - `canvas` with checked paint commands;
  - `h("icon")` with built-in and host icons;
  - `runScript` for automation scripts.
- **Plans**: `createIntentRunner(...).plan` checks up to 4 steps, then asks one confirm listing every step, and runs them in order, stopping at the first failure, with undo. `ConfirmRequest.steps`, `MAX_PLAN_STEPS`, and `useBisque().runPlan`.
- **Context bus**: `useBisque().emit` and `emitted`. Slots follow emitted values until the page changes.
- **Automations**: an optional `script`, run on the server through `runAutomation`'s `script` option. Only the query's columns are kept, and `AutomationState.memory` carries up to 64 KB between runs.
- **Templates** may carry code drafts. `templateDisclosure` lists the source's strings and its size.
- **Editing**: "Edit the code" (editor with live preview and Apply; `changedLines`), and "Convert to code" for spec artifacts (`ComposerTarget.turbo`). The composer offers `/turbo` in every chat. Where the slot takes no code, the code goes in as an add-on.
- **Admin policy**: the `turboPolicy` prop, with `blocked`, `addons`, `writesPerDay`, `approveShare` and `icons`.
- The conductor's instructions and `TURBO_GUIDE` cover add-ons, memory, timers, files, exports, plans, canvas and icons. The 4caster stand-in answers column, row-colour, shortcut and memory requests with `monthAddonDraft`. The demo's month table uses `useBisqueHook` and `useBisqueLayout` and mounts the command palette.
- **Feature tiers** (see the README's "Feature tiers"): every code capability is `main`, `turbo` or `off`. The parts:
  - `FEATURES`, `FEATURE_IDS` and `FEATURE_TIERS`, Bisque's own table and the lever for moving features out of Turbo (today all `turbo`);
  - `resolveFeatures`, `featureOn`, `featuresOn`, `featuresBehindTurbo`, `turboMatters` and `featureProblems` in `@bisquejs/contract`;
  - a contract-level `features` override, kept out of the manifest when unset, so hashes hold.

  `canTurbo` now means "code is not off". In `@bisquejs/spec`:
  - `codeFeatures(draft)` and `codeGuide(features)`, with `TURBO_GUIDE = codeGuide(FEATURE_IDS)`;
  - `validateCodeDraft` and `validateAutomation` take `turbo` and refuse features that are off or behind `/turbo`;
  - `fromTemplate` refuses code when `codeTemplates` is off.

  The conductor sends `code`, `features` and `withTurbo` in the context, and `turbo` only while `/turbo` matters. It accepts `propose_code` whenever code is on, and keeps a code proposal's Turbo state for its repair turn. `systemBlocks` takes `{ code: features }`. `TurboOptions.off` makes the runtime refuse what is off.

  `useBisque()` gains `features` and `featuresOff`. The composer hides `/turbo` once nothing is behind it. The badge reads "Code" when code is in the main product. The 4caster stand-in answers with code when the context says `code: on`.
- Breaking:
  - `TemplateImport.draft` and `toTemplate`/`templateDisclosure` take `AnyDraft`;
  - `createIntentRunner` returns a function with a `plan` property;
  - the contract `ProblemCode` union has two new members.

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
