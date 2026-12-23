# Bisque (working name)

Contract-bounded, end-user generative customization for embedded web apps. This is the v1 build from Appendix C of the working paper: a host declares a **contract** (resources, intents, slots, context, theme). Its users then ask for views and tools in plain language. A propose-only conductor turns each request into a declarative spec, and the spec runs on the user's data **in the host's browser**. The model never sees a record.

> _Bisque_ is a working name pending trademark clearance (D5). The name, package scope, CLI binary, env prefix and domains all live in [`packages/core/src/constants.ts`](packages/core/src/constants.ts). Domains use `.example`.

## Try it

```bash
npx -y pnpm@10.34.9 install
npx -y pnpm@10.34.9 test
npx -y pnpm@10.34.9 demo        # 4caster-shaped demo on http://localhost:5173
```

The demo starts the conductor as a separate HTTP service on `:8787` and the host app on `:5173`. The host's dev server plays the host backend: it holds the secret key and serves the token route. With `ANTHROPIC_API_KEY` set, the conductor calls `claude-opus-5-6`. Without it, a scripted stand-in answers. The stand-in is a set of rules that knows Flows A and B and the paper's limit cases, and it is not a model.

To try it:

- **Flow A.** On Month, open **✦ Add with AI**, then ask for _"Sankey of each product's % of sales by key account"_.
  - Refine with _"only Metro and TABAC, in pieces"_, then click **Apply**.
  - Clicking a product opens the host's own product panel.
- **Flow B.** In the sidebar, open **+ Add a page**, then ask _"Draft a 10% campaign for every product with lots expiring in 30 days"_.
  - Apply it, then open **Expiring → drafts** and run **Create drafts**.
  - One host-rendered confirm lists every draft. The new campaigns appear on the native Campaigns page, and **Undo** removes them.
- **Automations.** Ask _"email me expiring lots every Monday"_ (or _"add a note to each expiring lot, then email me…"_ for a two-step workflow) and apply it. Then, on **Automations**, press **Run now** to play the host's scheduler: the message lands in the demo's inbox, and a second run has nothing new to send. See [Automations](#automations).
- **Limits.** _"delete all orders from last month"_ is explained instead of attempted.

The website also serves this demo at `/demo/`, as a static build with no server: `pnpm --filter @bisquejs/demo build:hosted` (part of the site's build) runs the conductor and the token route inside the page, with the scripted stand-in (`examples/demo/src/inpage.ts`). That copy is the link to send people. It shows the same flows and the same inspector, but the custody boundary is between two objects in one tab, not two processes, so the local demo is the one that proves it. `pnpm test:e2e` runs the demo's browser tests against both.

## Using it from another repository

The packages are published on npm under the [`@bisquejs`](https://www.npmjs.com/org/bisquejs) scope. A
host installs them like any dependency:

```bash
npm i @bisquejs/react @bisquejs/next @bisquejs/contract
npx --no bisque init            # after npm i -D @bisquejs/cli
```

Use `npx --no` (or a local install) for the CLI: the unscoped name `bisque` on npm is an unrelated package.

Inside this monorepo the packages export TypeScript source, so nothing has to be built to run the tests or the demo.
Each package's `publishConfig` points a published or packed copy at `dist/` instead, and
`scripts/build-packages.ts` builds that (bundled ESM per entry point, plus declarations).

To try an unreleased build in a host without publishing it:

```bash
npx -y pnpm@10.34.9 run pack    # dist/ (ESM + .d.ts) per package, tarballs in out/
```

`pnpm pack` applies `publishConfig` and rewrites `workspace:*` to real versions, so the tarballs install with plain
npm (`"@bisquejs/react": "file:vendor/bisque/bisquejs-react-0.6.0.tgz"`). Add `overrides` for the
`@bisquejs/*` names so npm resolves the whole set from the tarballs. This is how Canon vendored Bisque before it
was on npm; see `docs/bisque-integration.md` in that repository.

All packages share one version; see [CHANGELOG.md](CHANGELOG.md).

The website runs with `npx -y pnpm@10.34.9 site`, on http://localhost:5180. Its accounts, apps and keys are simulated and stay in the browser's localStorage. [`apps/hosted`](apps/hosted/README.md) is the service behind the same dashboard with real accounts, teams, keys, a shared conductor and Stripe billing; try it with `npx -y pnpm@10.34.9 --filter @bisquejs/hosted dev`. Nobody has deployed it yet.

### Testing tools

Both pages are served by `pnpm demo`.

- **Inspector.** On both pages, the **Inspector** pill (bottom left) opens a drawer that lists everything Bisque does in the tab:
  - token mints, with the claims each request ran as;
  - every request to the conductor and its answer, as exact JSON;
  - every intent an artifact runs, with its checked arguments and whether undo is available;
  - every artifact save.

  For each proposal, it shows the host's own re-validation and the describer's text. Each request also gets a live custody scan. The scan checks the request against the text and numeric values of the host's records, which mirrors H3 from `eval`. A value found outside what the user typed is flagged in red. A number inside the draft under revision is listed as possible only, since a limit or threshold usually matches by chance. The scan skips small whole numbers, round hundreds, years and computed totals, and the panel says so.
- **Playground** (`/playground.html`). This is the conductor and the host's checks without a host page around them.
  - Pick the user and role, slot and context. Send prompts, and answer `ask` turns with one click.
  - The proposal lands in an editable JSON draft. Every edit is re-validated, re-described and re-previewed on local data. You can also load the reference drafts for Flows A and B, so specs can be tested without a model.
  - The preview panel shows the query result and the bucketed diagnostics, which you can send to the conductor. **Live actions** lets the preview run intents through the host confirm. **Save to demo** stores the draft as an artifact that the demo page then shows in its slot.

## Development

```bash
npx -y pnpm@10.34.9 lint         # Biome; warnings fail
npx -y pnpm@10.34.9 typecheck
npx -y pnpm@10.34.9 test
npx -y pnpm@10.34.9 build        # packages/*/dist, then the demo
npx -y pnpm@10.34.9 smoke:pack   # after build: installs the tarballs in a clean project and runs them
npx -y pnpm@10.34.9 test:e2e     # the demo and playground in a real browser
```

- **End-to-end tests** run against the scripted stand-in, even when the shell has `ANTHROPIC_API_KEY` set. The first run needs a browser: `npx -y pnpm@10.34.9 --filter @bisquejs/demo exec playwright install chromium`.
- **Packages** export `src/*.ts` inside this repository. `publishConfig` points the published copies at `dist/`, and `pnpm -r publish` releases the ten under `@bisquejs/*`. `pnpm build` writes each `dist/` and copies the root `LICENSE` into every package.
- **Releasing.** Bump the version in every `packages/*/package.json`, add a `CHANGELOG.md` entry, then tag: `git tag v0.3.0 && git push origin v0.3.0`. [`release.yml`](.github/workflows/release.yml) re-runs the checks, packs the packages and publishes each version the registry doesn't have yet, with provenance. It authenticates through npm's trusted publishing, so no token is stored: each package needs this repository and `release.yml` set as its trusted publisher on npmjs.com. That setting only exists once a package does, so a release that adds a package needs a granular npm token (read and write, bypass 2FA, short expiry) as the `NPM_TOKEN` repository secret: the workflow then publishes with it, new packages first, and publishes nothing else if one of them is refused. Delete the secret and the token once the new package has its trusted publisher.
- **Vercel.** `vercel.json` deploys `apps/site` and the conductor as one project, so leave the project's Root Directory at the repository root. The conductor's function keeps pushed contracts, open proposals and limit counts in one instance's memory (see `packages/conductor/server.ts`). `vercel dev` serves the site, but can't start the conductor yet, so run that with `tsx packages/conductor/src/serve.ts`.
- **Formatting.** `pnpm format` applies the Biome formatter, and CI fails on unformatted files (`pnpm format:check`).
- **CI** (`.github/workflows/ci.yml`) runs all of the above on pull requests and on `main`.
- **Nightly corpus** (`.github/workflows/nightly-corpus.yml`) runs the eval corpus against the real model and writes the report to the run's summary. It costs money per run; a run started by hand can choose a cheaper model. Until the repository has an `ANTHROPIC_API_KEY` secret, the corpus job shows as skipped and the run carries a warning that says why. A custody hit or a failed model call fails the run. Cases with an unexpected outcome only show in the report.

## Running the conductor

Limits apply per session token's user and tenant, before any model call. Over a limit, the answer is a 429 with `Retry-After`. A failed model call is logged in the usage log (status and error class only) and answered with a 503. Request bodies over 1 MiB get a 413 (`maxBodyBytes`).

`BISQUE_MODEL` chooses the model. There is one option per price (US dollars per million tokens, from [Anthropic's price list](https://platform.claude.com/docs/en/about-claude/pricing) on 2026-12-23; `MODEL_OPTIONS` in `packages/core/src/models.ts`):

| `BISQUE_MODEL`   | Model               | Input | Output |                                                            |
| ---------------- | ------------------- | ----- | ------ | ---------------------------------------------------------- |
| `haiku`          | `claude-haiku-5-5`  | 0.10  | 0.50   | 0.50 and 2.50 when the whole prompt is over 100,000 tokens |
| `sonnet`         | `claude-sonnet-5-6` | 2     | 10     |                                                            |
| `opus` (default) | `claude-opus-5-6`   | 4     | 20     | needs 30-day data retention at Anthropic                   |
| `fable`          | `claude-fable-5-2`  | 8     | 40     | needs 30-day data retention at Anthropic                   |

Any other model id works too. For customers promised zero data retention, use one that allows it, such as `claude-opus-5-5`. The eval corpus has not yet been run against these models, the default included; run it (`pnpm --filter @bisquejs/eval corpus`, with `BISQUE_MODEL` set) before you rely on one.

| Variable                             | Default   |                                                |
| ------------------------------------ | --------- | ---------------------------------------------- |
| `BISQUE_LIMIT_USER_PER_MINUTE`       | 20        | requests per minute for one user               |
| `BISQUE_LIMIT_TENANT_PER_MINUTE`     | 120       | requests per minute for one tenant             |
| `BISQUE_LIMIT_TENANT_TOKENS_PER_DAY` | 5,000,000 | model tokens per UTC day for one tenant        |
| `BISQUE_PROPOSALS_DIR`               | in memory | where open proposals wait, as owner-only files |

- **Several instances.** The built-in limiter counts per process, so each instance enforces these limits on its own. To limit across instances, implement `Limiter` over a shared store and pass it as `limiter`.
- **Open proposals** only serve the diagnostics repair turn, so losing one costs that turn and nothing else. `BISQUE_PROPOSALS_DIR` keeps them across restarts, or across instances on a shared volume. Those files hold the user's prompts and shared values until the proposal expires. `ProposalStore` is the seam for anything else.

## Layout

| Package                    | What it holds                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core`            | constants (D5), errors, HS256 session tokens, hashing, count buckets                                                                                                                                                                                                                                                                                                                                                                  |
| `packages/contract`        | `defineBisque`, `ref`, `derived`, manifest + hash, semver diff with `renamedFrom`, the model's reference text                                                                                                                                                                                                                                                                                                                         |
| `packages/ir`              | query IR, validator (Proposition 1: declared reads, joins only along refs, mandatory limit), in-memory executor, local `match` resolution, `serveQuery`/`serveDistinct` for hosts whose data lives on their server                                                                                                                                                                                                                    |
| `packages/sql`             | `compileSql`, `runSql`, `serveSqlQuery`/`serveSqlDistinct`: the same queries as one parameterised statement in the host's Postgres, MySQL or SQLite database, scoped per tenant, with the in-memory executor's answers                                                                                                                                                                                                                |
| `packages/spec`            | L1 catalog (sankey, bar, line, area, table, kpi, grid, actionTable, params, boards with metrics and series cards), formulas (`expr`), draft validator, deterministic describer, Adjust panel, bucketed diagnostics, wire protocol, automation schema and runner, theme-token validation and describer, templates (specs shared across tenants)                                                                                        |
| `packages/turbo`           | Bisque Turbo: the QuickJS interpreter for code artifacts, the contract-checked bridge (`contractHost`), the tree and CSS sanitizer, and the shadow-root surface they draw into                                                                                                                                                                                                                                                        |
| `packages/conductor`       | Hono service: propose-only tools (`propose_spec`, `propose_patch`, `propose_code`, `propose_theme`, `propose_automation`, `ask`, `explain_limit`), cloud validation, one repair turn, diagnostics loop, usage log (D4), `ModelProvider` seam (D2) with Anthropic, Gemini and OpenAI providers and `fallbackProvider`; `Limiter` and `ProposalStore` seams; `admit` hook for host limits; `staticRegistry` for an in-process conductor |
| `packages/react`           | `BisqueProvider`, `BisqueSlot`, `BisqueNav`/`BisquePage`, `useSurface`/`useExtension`/`BisqueCustomize`, Composer with spec, patch, theme and automation proposal cards, `ThemeControls`, SVG renderers, host confirm, intent runner, `ArtifactStore` (memory, localStorage, Supabase; D1), `remoteExecutor`                                                                                                                          |
| `packages/next`            | `defineBisque` re-export for `bisque.config.ts`; `@bisquejs/next/server`: `mintBisqueToken`, `createTokenRoute`, CSP helpers; `@bisquejs/next/conductor`: `conductorRoute()` mounts the conductor as route handlers                                                                                                                                                                                                                   |
| `packages/cli`             | `bisque init [--agent]`, `introspect --from supabase`, `review [--sign]`, `check`, `push`                                                                                                                                                                                                                                                                                                                                             |
| `packages/agent-kit`       | `agents.md` + `SKILL.md`: the coding-agent playbook that stops at the review sheet                                                                                                                                                                                                                                                                                                                                                    |
| `eval`                     | canary seeding, traffic recorder, headless corpus runner, H3 CI test, latency/token report                                                                                                                                                                                                                                                                                                                                            |
| `examples/4caster-fixture` | Listing 1 adapted to 4caster's types, a seeded store, the host's write functions, reference drafts, the scripted stand-in                                                                                                                                                                                                                                                                                                             |
| `examples/finance-fixture` | an invoicing contract (customers, invoices, suppliers, bills, bank accounts), a seeded store and the CFO early-warning board                                                                                                                                                                                                                                                                                                          |
| `examples/demo`            | the Vite demo above, with its inspector, playground and end-to-end tests                                                                                                                                                                                                                                                                                                                                                              |
| `apps/site`                | the website for teams adding Bisque: homepage, simulated sign-up and login, dashboard, documentation                                                                                                                                                                                                                                                                                                                                  |
| `apps/hosted`              | the hosted service: accounts, teams, app keys, a shared conductor and Stripe billing on Postgres, serving the same dashboard. Private, not deployed                                                                                                                                                                                                                                                                                   |
| `scripts`                  | the package build and the tarball smoke test                                                                                                                                                                                                                                                                                                                                                                                          |

The real 4caster integration belongs on a branch of the 4caster repository (C.4). Canon (`../curia`) vendors main's tarballs on its `bisque-automations` branch (built on `bisque-integration`): its plugin sandbox, marketplace and conductor were replaced by Bisque views, a template gallery, theme proposals and automations delivered by email from its daily cron.

## CLI

```bash
npx -y pnpm@10.34.9 bisque review --cwd examples/4caster-fixture
npx -y pnpm@10.34.9 bisque check  --cwd examples/4caster-fixture   # exits 1 until someone signs
```

- **`introspect`** replays `supabase/migrations/*.sql` (tables, FKs, `check … in (…)` enums, `comment on`, `alter table`). It writes a conservative draft: system tables, profiles and internal-looking columns are excluded. Everything that needs a person is marked, and a quality score is printed.
- **`review`** prints the sheet from §7.7. **`review --sign "<name>"`** writes `bisque.review.json`. It refuses when a money or destructive intent lacks `confirm`, or when a derived fixture total does not match the host's screen.
- **`check`** is the CI gate (Listing 8). It reports:
  - the contract diff against `.bisque/contract.lock.json`;
  - artifacts that would break (from `--artifacts export.json`), after automatic `renamedFrom` migration;
  - unbounded or unconfirmed intents;
  - quality;
  - derived fixture totals;
  - whether the review is signed for _this_ contract hash.
- **`push`** refuses an unsigned or stale review, then sends names and schemas only.

## Invariants (C.6) and where they are tested

| #   | Invariant                                                                                              | Test                                                                                    |
| --- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| 1   | No record value reaches the conductor (except `share` fields and buckets)                              | `eval/test/custody.test.ts` (canaries, H3 = 0), `packages/react/test/flows.test.tsx`    |
| 2   | The conductor has no write or save tool                                                                | `packages/conductor/test/conductor.test.ts`                                             |
| 3   | Host validation is the authority                                                                       | composer re-validates every proposal; `flows.test.tsx`, `spec.test.ts`                  |
| 4   | Descriptions come from code                                                                            | `spec.test.ts` describer snapshot; composer renders only `describeDraft`                |
| 5   | Writes only through declared intents with schema-checked args                                          | `packages/react/test/intents.test.ts`                                                   |
| 6   | Confirm is host-rendered with exact args                                                               | `intents.test.ts`, `flows.test.tsx` (Flow B)                                            |
| 7   | No CSS, URLs or HTML in specs (code artifacts: sanitized); typed theme tokens                          | `spec.test.ts`, `theme.ts`                                                              |
| 8   | Every change is a revision; undo writes forward                                                        | `ArtifactStore.saveRevision` compare-and-set; `provider.revert`                         |
| 9   | Code artifacts run only in the interpreter; their reads, writes and navigation go through the contract | `packages/turbo/test/turbo.test.ts`, `flows.test.tsx`, `examples/demo/e2e/turbo.e2e.ts` |

## Milestones (C.5)

|        | Status                                                                                                                                                                                                            |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M0     | ✓ Proposition 1 property test; derived `sales` equals the month table's total on a fixture month                                                                                                                  |
| M1     | ✓ Renderers, describer snapshot, structured rejections. Renders through Bisque's own SVG catalog; hosts can pass their own components (`renderers`, I4). Wiring 4caster's Recharts happens on the 4caster branch. |
| M2     | ✓ in the demo and tests (A1–A7, A10–A11 equivalents); latency and tokens logged per call type                                                                                                                     |
| M3     | ✓ one confirm for a batch, audit rows carry the artifact id, undeclared or bad-arg intents refused                                                                                                                |
| M4     | ✓ CLI and agent kit. Not yet run against a fresh copy of 4caster by an agent.                                                                                                                                     |
| M5     | ✓ CI canary test, using the scripted stand-in; `pnpm --filter @bisquejs/eval corpus` runs the same corpus against the real model when a key is set, nightly once the secret is added                              |
| M6, M7 | not started (stretch / after v1)                                                                                                                                                                                  |

## Automations

A host can let users ask for rules that run on their own: _"email me when a critical card has been open for more than a week"_, _"every Monday, add overdue invoices to my tasks"_. They are off unless the contract declares them:

```ts
defineBisque({
  // …
  intents: {
    "task.add": { policy: "toast-undo", args: z.object({ card_id: id }), automate: true }, // may run unattended
  },
  automations: {
    cadence: "day", // how often the host's scheduler ticks: "day" or "hour"
    channels: { email: { label: "email" } },
    timeZone: "Europe/Bucharest", // schedules are read in this zone (default UTC)
    maxPerUser: 20,
  },
});
```

- **What an automation is.** Data, like a spec: a `schedule` (`day`, `weekday`, `week` on a day, `month` on a date, `hour`; an `at` hour only when `cadence` is `"hour"`), a query, `when` (`rows`, or `always` for a digest), `repeat` (`new` reports each row once by its `key`; `all` every time), the `columns` a message shows, and `then`: one action (`notify` on a declared channel, or an `intent` marked `automate`) or a workflow.
- **Workflows.** `then` can be a list of up to four steps: intents run in order for each row, then at most one `notify`, last, which reports the rows every step succeeded for (_"add each overdue invoice to my tasks, flag it, then email me the list"_). A row moves on only when the step before it succeeded. One that fails stays in `state.progress` and resumes at the failed step on the next run, so earlier steps are not repeated, and it counts as reported only once every step has run.
- **Proposing.** The conductor has a propose-only tool for this, `propose_automation`, and sends the automation format only to hosts that declare automations. The composer turns it on per request (`automations: true`) when the host passes `onAutomationApply` and the role may automate. The card text comes from `describeAutomation`, and the preview shows what matches today, on the user's data, in the browser.
- **Saving and running.** On Apply the provider calls `onAutomationApply(automation, { replaces })`; the host stores it for the user. The host's scheduler calls `runAutomation` from `@bisquejs/spec` for each one, as its owner: it re-validates against today's contract and role (a rule that no longer fits is marked `broken`), decides whether it is due (`isDue`, catching up once after a missed tick), loads only the touched resources through the host's loader, runs the query, and calls the host's `notify` or `act`. It returns the state to store: last run, status, and the keys already reported.
- **Custody and safety.** Rows never reach the model. A channel always delivers to the automation's owner; the model can name a channel but never an address. An intent can run unattended only with `automate: true`, and `defineBisque` refuses that for `confirm`, `destructive` and `money` intents. One run reports or acts on at most 50 rows, and an intent action at most the intent's `batch`.

## Pages, calculators and formulas

One request can ask for a whole page: _"a break-even calculator with KPI cards and a revenue-versus-cost chart"_, _"a CFO early-warning page with overdue invoices, upcoming supplier payments and monthly net margin"_. The conductor answers with a **board**: one spec whose body is `component: "board"`, up to 8 cards (`full`, `half` or `third` width) per tab sharing one set of params, at most 12 queries per tab. Everything below is still data that the host validates; there is no code, CSS, URL or HTML anywhere in it.

- **Formulas** (`expr`): numbers, columns, params and `add`, `sub`, `mul`, `div`, `pct`, `min`, `max`, `abs`, `round`, `ceil`, `floor`, `positive`, `daysSince`, `daysUntil`, at most 8 deep and 64 nodes. Division by zero and missing values give an empty result, never `Infinity`. The validator checks every reference; the describer writes each formula out in words (_"net income = revenue − expenses"_).
- **`metrics` cards** compute KPI values from params and earlier metrics, in order: a what-if calculator needs no records at all. **`series` cards** chart up to 4 formulas over a range of one variable (2–200 steps), with an optional marked point, such as revenue and total cost over units with the break-even point marked.
- **Number inputs** (`control: "number"`, with `min`, `max` and `step`) recompute the page in the browser as the user types. Values are never sent to the conductor and never written to the host: trying a scenario changes nothing in the user's records.
- **Views** gain `derive` (columns computed per row with a formula), `combine` (merge up to two more queries on shared key columns, such as revenue by month next to bills by month) and `highlight` (mark rows or a KPI `bad`, `warn` or `good` when a condition holds; tones map to fixed classes and `--bq-bad`/`--bq-warn`/`--bq-good`, never to a colour the model chose). Bar charts draw negative values below a zero line.
- **Queries** gain `bucket` (group a date column by day, week, month, quarter or year; weeks start on Monday) and a `where` on each measure (_"sum of amount where status is sent"_; SQL `FILTER`). Both run the same in memory and in `@bisquejs/sql`.
- **Gaps.** When part of a request is outside the contract, the board lists it under `gaps` with a reason from a fixed set (`not_in_app`, `not_allowed`, `needs_change`, `outside_data`, `not_supported`), and the page shows _"Not included: … because …"_ in the host's own words. Nothing missing is silently dropped, and nothing is made up to fill it.
- **Diagnostics** are for single views; the conductor refuses them for a board.

The finance fixture shows the CFO page against a contract that has invoices, bills and bank accounts. The 4caster fixture shows the same request against a contract that has none of them: the stand-in builds what 4caster can show (sales by month, by key account, expiring lots) and lists the rest as gaps.

## Analysis parts

Comparisons, rankings, bands, projections and filters are built from a few general parts, not from a feature per question. Each is data, bounded in size, checked by the host validator against the contract and the columns it reads, and described in words by code (Invariant 4). None of them reads anything new: they work on the rows the view's own declared queries return, in the browser.

| Part                                                 | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Covers, for example                                                                                |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| **Conditions** (`where`, `having`, `filter`, `when`) | Comparisons in `any` (OR) and `all` groups, 3 deep and 40 comparisons at most; `contains` / `notContains` (case-insensitive text)                                                                                                                                                                                                                                                                                                                                        | "overdue or disputed", text search                                                                 |
| **`having`**                                         | Conditions on totals after grouping; on a grand total, a threshold that leaves one row or none                                                                                                                                                                                                                                                                                                                                                                           | customers billed over 10,000; alerts when a total crosses a line (with automations)                |
| **Measures**                                         | `percentile` (`p` 0–1; 0.5 is the median) and `stddev`, alongside sum, avg, min, max, count                                                                                                                                                                                                                                                                                                                                                                              | median invoice, spread                                                                             |
| **Window columns** (`derive[].window`)               | `prev`, `next`, `shift` (by calendar offset), `running`, `moving`, `rank`, `share`, `trend`, per partition                                                                                                                                                                                                                                                                                                                                                               | month over month, same month last year, YTD (partition by year), 3-month average, rank, % of total |
| **Cases** (`derive[].cases`)                         | A text label from the first condition that holds                                                                                                                                                                                                                                                                                                                                                                                                                         | aging bands, size tiers                                                                            |
| **Steps** (`steps`, ≤6)                              | `derive`, `filter`, `group`, `sort`, `top` (with `rest` folded into one "Other" row) and `forecast` on the view's rows                                                                                                                                                                                                                                                                                                                                                   | sort or filter by a computed column, top 5 + Other, a 12-month forecast with a likely range        |
| **Forecasts** (`forecast` step)                      | A straight line, Holt's damped trend, or Holt-Winters with a repeating pattern (12 months, 4 quarters, 52 weeks, 7 days), fitted by a grid search; `auto` holds back the latest periods and keeps the model that predicted them best. Each forecast has a likely range (`range`, 80% by default) as `<col>_low` / `<col>_high`. Line and area charts draw it dashed with the range shaded, and say which method was used and how far off it was on the periods held back | seasonal sales, cash projections                                                                   |
| **Filter controls** (params)                         | `date`, `dateRange`, `text`, `select` with options read from the data (`from`) and "All", and `pick`, set by clicking a row, bar or slice (`onClick.set`)                                                                                                                                                                                                                                                                                                                | date pickers, search boxes, click-to-filter                                                        |
| **Optional params**                                  | `{ param, optional: true }` leaves a comparison out while the param is empty; `part: "from" \| "to"` reads one end of a range                                                                                                                                                                                                                                                                                                                                            | "All", an empty search, an open-ended range                                                        |
| **Charts**                                           | `pie` (donut), `scatter`, `heatmap`, `funnel`, `waterfall`, `gauge`                                                                                                                                                                                                                                                                                                                                                                                                      | parts of a whole, correlation, grids, bridges, progress to a target                                |
| **Tabs**                                             | A board's `tabs` (2–6), each with up to 8 cards and 12 queries; only the open tab's views run                                                                                                                                                                                                                                                                                                                                                                            | pages with more than 8 cards                                                                       |
| **Metrics from data**                                | A metric's `from`: a query (with combine, derive and steps) reduced to one number (`first`, `last`, `sum`, `avg`, `min`, `max`, `count`, `slope`)                                                                                                                                                                                                                                                                                                                        | cash runway = cash ÷ average monthly bills                                                         |
| **Exports**                                          | CSV of the rows on screen and print, on for every role unless the contract turns them off (`exports: { csv: false }`) or limits them (`roles`); CSV cells a spreadsheet would run as formulas are escaped                                                                                                                                                                                                                                                                | taking a table to a spreadsheet                                                                    |
| **Page reports**                                     | An automation can carry `sections` (up to 7) and its own `combine`, `derive` and `steps`; `reportFromBoard` turns a page into one, as the page opens, and the page menu offers "Send me this every Monday" when the host takes automations                                                                                                                                                                                                                               | a weekly email of a dashboard                                                                      |

Still out of reach, by design: maps (no geometry in the contract), commentary written about the data (the model never sees records), changing records outside declared intents, data from outside the app, and comparisons with other companies. The conductor lists these as gaps.

The finance fixture's `analysisDraft` uses most of these parts on one tabbed board, and `examples/finance-fixture/test/analysis.test.ts` checks every number against the seed data. The 4caster stand-in answers "sales trends" with `salesTrendsDraft`.

## Aggregate-only fields

A contract can let people see totals of a field without its single values, such as salaries or margins:

```ts
people: {
  fields: { id: z.string(), team: z.string(), salary: z.number() },
  disclose: { salary: "aggregate" },
  discloseOver: { min: 5 }, // the default
},
```

- **What is allowed.** `sum`, `avg` and `count` measures. The field cannot be selected, filtered on, grouped by or used in any other measure, because a minimum or a filter gives single values away. The model is told the rule, and the validator refuses anything else with `aggregate_only`.
- **How many.** A result over fewer than `min` records is empty. `per` counts something other than rows: with `per: "person_id"` on payslips, five payslips of one person are one person.
- **Where it holds.** `serveQuery` and `@bisquejs/sql` apply it on the server, so the values never leave it. `memoryExecutor` holds rows the browser already has: views follow the rule, but anyone can read those rows in the browser's developer tools. Do not load a field into the browser that its user may not see.
- **What it does not do.** Someone who can filter on other fields can still compare two allowed totals that differ by one record. This is a display rule, not differential privacy.

Contracts that declare none keep the same hash. Adding `disclose` to a field is a breaking change in `bisque check`, because saved views may show its values.

## Patches to the host's own screens (L2)

Where the contract offers it, users can change the app's own screens by asking: _"hide History and put Bills first"_, _"add a column with what is still to pay"_, _"mark overdue invoices red"_.

```ts
surfaces: {
  "nav.main": {
    label: "in the main menu",
    items: { home: { label: "Home", required: true }, bills: { label: "Bills" }, history: { label: "History" } },
    allow: ["hide", "rename", "reorder"], // the default
  },
},
extensionPoints: {
  "invoices.extra": { row: "invoices", returns: "number", label: "in the invoice list" }, // or "text" or "tone"
},
```

The host draws its screen as before and asks Bisque what the user changed:

```tsx
const items = useSurface("nav.main"); // [{ id, label, original, hidden }] in the user's order
const { columns, tone } = useExtension("invoices.extra"); // columns: [{ id, title, value(row), text(row) }]

<BisqueCustomize target="nav.main" />; // the "Customize" button and the changes in force
```

- **A patch is data.** It hides, shows, renames or reorders a surface's items, or computes one number, label or tone per row with the same formulas and conditions as a view. It cannot add markup, reach another part of the page or change records.
- **It is an artifact like any other:** checked by the host, described by code, previewed live on the real screen, private until shared, revised and undone as revisions. The team's patches apply first, then the user's own.
- **Hiding is not access control.** Items marked `required` cannot be hidden. Keep your own checks on what each item opens.
- **Aggregate-only fields** cannot be used in a cell, and a role needs read access to the rows.
- `bisque check` reports patches that a contract change breaks, follows `renamedFrom` in cells, and treats narrowing a surface as breaking.

Contracts that offer neither keep the same hash, and the model gets the `propose_patch` tool only for contracts that do. An extension point whose `returns` is anything else is published but not offered to users, as before.

## Bisque Turbo (code artifacts)

Specs are data, so they can only draw what the catalog knows. **Bisque Turbo** is the L3 layer: any user, in any app Bisque is integrated in, can type `/turbo` in the composer, and the model then answers with a small JavaScript program instead, and the user can change almost anything about how a view looks and behaves (_"make the bars horizontal, add a search box, and let me click one to add a note"_). The trade is deliberate: a bad program can show something wrong inside its own box, but it never gets more access than a spec has.

- **Turning it on.** Typing `/turbo` in the composer turns Turbo on for that chat, `/turbo off` turns it off, and `/turbo <request>` turns it on and asks at once. The command never reaches the conductor; requests in a Turbo chat carry `turbo: true`, and only those can get `propose_code` (and the code guide in the system prompt, as its own cached block after the shared prefix). Turbo needs no contract change and no role: every slot that takes views or pages can hold code, and code reads and changes only what the user's role allows. A chat that revises a code artifact starts with Turbo on. A host whose Content Security Policy cannot allow WebAssembly turns it off for the whole app with `turbo: false`; only such a contract carries `turbo` in its manifest, so other hashes are unchanged.
- **What the model writes.** `bisque.app({ state, load, view, css })` with `h()` for elements, `bisque.query(ir)`, `bisque.act(intent, calls)`, `bisque.navigate(name, args)`, `set`, `reload`, the page `context`, `locale`, `today`, theme tokens and `fmt` helpers (`TURBO_GUIDE` in `@bisquejs/spec`). The draft also declares the resources it reads and the intents it may call.
- **Where it runs.** In QuickJS compiled to WebAssembly (`@bisquejs/turbo`), inside the page. The interpreter has no `fetch`, sockets, WebRTC, DOM, timers or storage, so nothing it computes can leave except through the bridge. A sandboxed iframe was not enough, because no major browser enforces a CSP that blocks WebRTC.
- **The bridge is the contract.** Each `query` passes the same validator as a spec (declared reads, the user's role, joins along references, a limit) and runs on the host's executor. Each `act` goes through the host's intent runner, with its confirm, and only within 10 seconds of a real click, submit, change or Enter/Space key (four per gesture). `navigate` uses declared navigations. In the composer's preview, writes and navigation do nothing.
- **What it draws.** A tree that the host sanitizes (allowlisted HTML and SVG tags and attributes; no links, images, frames, scripts, `href`, `src` or remote `url()`; CSS checked declaration by declaration, no `:host` or `:root`) and patches into a shadow root whose host is `contain: layout paint style` with `overflow: clip`, so it cannot cover the app around it.
- **Limits.** 1 s per entry into the interpreter, 32 MB, 20 queries per load or event, 5,000 nodes, 60,000 characters of source.
- **Checking and errors.** `validateCodeDraft` checks the placement, title, reads and acts against the contract and role, and `describeCodeDraft` writes the card (what it reads, what it may change and which changes ask first). The user can read the source from the card or the artifact menu. When a preview fails, the conductor gets the phase, an error kind from a fixed list, a line number and, only for syntax errors, the compiler's message; one repair turn follows, as with spec diagnostics.
- **CSP.** Pages that send one need `'wasm-unsafe-eval'` in `script-src`. `bisqueCsp({ conductorUrl })` adds it unless you pass `turbo: false`; `mergeCsp` leaves a policy that does not restrict scripts unrestricted.

With Turbo on, the 4caster stand-in answers view requests with a product leaderboard (`leaderboardSource` in `examples/4caster-fixture/src/turbo.ts`): SVG bars with search, a click for details, a link to the product and a note form that calls `note.add`.

## Not in v1 (C.2)

Billing and the hosted conductor are built (`apps/hosted`) but not deployed, and have not been run against Stripe itself.

Views still run only while open: the spec validator rejects `schedule`, `channel`, `cron` and `notify` in a view and points at automations instead. No Vendo code was copied, so there is no `NOTICE` yet (D6). The host confirm follows its approval-card idea (labels and display formats per argument) in original code.

## Open questions for George (C.8)

1. Access to the 4caster repository and a non-production Supabase project for the integration branch.
2. Who signs the 4caster review sheet.

Settled: L3 did not need Canon's (`curia`) code. Bisque Turbo has its own interpreter and bridge, and Canon runs on Bisque L1. The conductor's default model is `claude-opus-5-6` with server-side fallbacks (see [Running the conductor](#running-the-conductor)).
