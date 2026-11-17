# Bisque (working name)

Contract-bounded, end-user generative customization for embedded web apps. This is the v1 build from Appendix C of the working paper: a host declares a **contract** (resources, intents, slots, context, theme). Its users then ask for views and tools in plain language. A propose-only conductor turns each request into a declarative spec, and the spec runs on the user's data **in the host's browser**. The model never sees a record.

> _Bisque_ is a working name pending trademark clearance (D5). The name, package scope, CLI binary, env prefix and domains all live in [`packages/core/src/constants.ts`](packages/core/src/constants.ts). Domains use `.example`.

## Try it

```bash
npx -y pnpm@10.34.9 install
npx -y pnpm@10.34.9 test
npx -y pnpm@10.34.9 demo        # 4caster-shaped demo on http://localhost:5173
```

The demo starts the conductor as a separate HTTP service on `:8787` and the host app on `:5173`. The host's dev server plays the host backend: it holds the secret key and serves the token route. With `ANTHROPIC_API_KEY` set, the conductor calls `claude-opus-5-5`. Without it, a scripted stand-in answers. The stand-in is a set of rules that knows Flows A and B and the paper's limit cases, and it is not a model.

To try it:

- **Flow A.** On Month, open **✦ Add with AI**, then ask for _"Sankey of each product's % of sales by key account"_.
  - Refine with _"only Metro and TABAC, in pieces"_, then click **Apply**.
  - Clicking a product opens the host's own product panel.
- **Flow B.** In the sidebar, open **+ Add a page**, then ask _"Draft a 10% campaign for every product with lots expiring in 30 days"_.
  - Apply it, then open **Expiring → drafts** and run **Create drafts**.
  - One host-rendered confirm lists every draft. The new campaigns appear on the native Campaigns page, and **Undo** removes them.
- **Automations.** Ask _"email me expiring lots every Monday"_ (or _"add a note to each expiring lot, then email me…"_ for a two-step workflow) and apply it. Then, on **Automations**, press **Run now** to play the host's scheduler: the message lands in the demo's inbox, and a second run has nothing new to send. See [Automations](#automations).
- **Limits.** _"delete all orders from last month"_ is explained instead of attempted.

## Using it from another repository

The packages export TypeScript source inside this monorepo. For a host
outside it:

```bash
npx -y pnpm@10.34.9 run pack    # dist/ (ESM + .d.ts) per package, tarballs in out/
```

`publishConfig` points each package's exports at `dist/` and `pnpm pack`
rewrites `workspace:*` to real versions, so the tarballs install with plain
npm (`"@bisque/react": "file:vendor/bisque/bisque-react-0.3.0.tgz"`). Add
`overrides` for the `@bisque/*` names so npm never asks a registry for that
scope. Canon does exactly this; see `docs/bisque-integration.md` in that
repository for the whole account.

All packages share one version. Bump it before a host re-vendors, since npm keeps an installed tarball whose version hasn't changed; see [CHANGELOG.md](CHANGELOG.md).

The website runs with `npx -y pnpm@10.34.9 site`, on http://localhost:5180. Its accounts, apps and keys are simulated and stay in the browser's localStorage. To connect a real service, serve the REST API documented on `httpAccountService` in `apps/site/src/account.ts` and build with `VITE_ACCOUNT_API` set to its base URL, or implement `AccountService` another way.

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
npx -y pnpm@10.34.9 check        # lint + formatting, as CI runs it (pnpm format fixes formatting)
npx -y pnpm@10.34.9 typecheck
npx -y pnpm@10.34.9 test
npx -y pnpm@10.34.9 build        # packages/*/dist, then the demo
npx -y pnpm@10.34.9 smoke:pack   # after build: installs the tarballs in a clean project and runs them
npx -y pnpm@10.34.9 test:e2e     # the demo and playground in a real browser
```

- **End-to-end tests** run against the scripted stand-in, even when the shell has `ANTHROPIC_API_KEY` set. The first run needs a browser: `npx -y pnpm@10.34.9 --filter @bisque/demo exec playwright install chromium`.
- **Packages** export `src/*.ts` inside this repository. `publishConfig` points the packed copies at `dist/`. They stay `private` until the name is cleared (D5), so tarballs are the way to consume them for now.
- **Vercel.** `vercel.json` deploys `apps/site` and the conductor as one project, so leave the project's Root Directory at the repository root. Connect a Redis over REST (Upstash, or Vercel's Redis integration, which sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`) and the conductor's instances share pushed contracts, open proposals and limit counts. Without one, each instance keeps them in its own memory (see `packages/conductor/server.ts`). `vercel dev` serves the site, but can't start the conductor yet, so run that with `tsx packages/conductor/src/serve.ts`.
- **Formatting.** `biome.jsonc` configures the formatter and CI fails on unformatted code (`pnpm check`). Run `pnpm format` before committing.
- **CI** (`.github/workflows/ci.yml`) runs all of the above on pull requests and on `main`.
- **Nightly corpus** (`.github/workflows/nightly-corpus.yml`) runs the eval corpus against the real model and writes the report to the run's summary. It costs money per run, and it is skipped until the repository has an `ANTHROPIC_API_KEY` secret. A custody hit or a failed model call fails the run. Cases with an unexpected outcome, and wrong answers (H2: a proposal whose numbers differ from the case's reference query), only show in the report.

## Running the conductor

Limits apply per session token's user and tenant, before any model call. Over a limit, the answer is a 429 with `Retry-After`. A failed model call is logged in the usage log (status and error class only) and answered with a 503. Request bodies over 1 MiB get a 413 (`maxBodyBytes`).

| Variable                             | Default   |                                                          |
| ------------------------------------ | --------- | -------------------------------------------------------- |
| `BISQUE_LIMIT_USER_PER_MINUTE`       | 20        | requests per minute for one user                         |
| `BISQUE_LIMIT_TENANT_PER_MINUTE`     | 120       | requests per minute for one tenant                       |
| `BISQUE_LIMIT_TENANT_TOKENS_PER_DAY` | 5,000,000 | model tokens per UTC day for one tenant                  |
| `BISQUE_PROPOSALS_DIR`               | in memory | where open proposals wait, as owner-only files           |
| `BISQUE_TENANT_LIMITS`               | none      | JSON limits for named tenants (plans), over the defaults |
| `BISQUE_PREVIOUS_SECRET_KEYS`        | none      | keys still accepted while rotating the secret            |
| `BISQUE_PUSH_KEY`                    | none      | when set, the only key `bisque push` may use             |
| `BISQUE_REDIS_REST_URL`, `_TOKEN`    | none      | a shared Redis for several instances                     |

- **Several instances.** Set `BISQUE_REDIS_REST_URL` and `BISQUE_REDIS_REST_TOKEN` (or Upstash's `UPSTASH_REDIS_REST_*`, or Vercel's `KV_REST_API_*`) and both entry points keep contracts, open proposals and limit counts in that Redis, so every instance shares them. `BISQUE_KV_PREFIX` (default `bisque:`) namespaces the keys. Open proposals in Redis hold the user's prompts and shared values until they expire, as the proposal files do, so keep that database private. Shared limits use fixed one-minute windows, which can let up to twice a rate through across a window boundary. Without Redis, each instance counts on its own. `kvRegistry`, `kvProposals` and `kvLimiter` take any `KeyValue`, so another store needs only those four methods.
- **Open proposals** only serve the diagnostics repair turn, so losing one costs that turn and nothing else. `BISQUE_PROPOSALS_DIR` keeps them across restarts, or across instances on a shared volume. Those files hold the user's prompts and shared values until the proposal expires. `ProposalStore` is the seam for anything else.

## Layout

| Package                    | What it holds                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core`            | constants (D5), errors, HS256 session tokens, hashing, count buckets                                                                                                                                                                                                                                                                                                                                 |
| `packages/contract`        | `defineBisque`, `ref`, `derived`, manifest + hash, semver diff with `renamedFrom`, the model's reference text                                                                                                                                                                                                                                                                                        |
| `packages/ir`              | query IR, validator (Proposition 1: declared reads, joins only along refs, mandatory limit), in-memory executor, local `match` resolution, `serveQuery`/`serveDistinct` for hosts whose data lives on their server, `serveSql` to run queries in Postgres or SQLite                                                                                                                                  |
| `packages/spec`            | L1 catalog (sankey, bar, line, area, pie, scatter, heatmap, table with highlight/bar/totals, kpi, stats, grid, actionTable, form, params, captions, targets), calculated columns, draft validator, deterministic describer, Adjust panel, bucketed diagnostics, wire protocol, automation schema and runner, theme-token validation and describer, templates (specs shared across tenants)           |
| `packages/conductor`       | Hono service: propose-only tools (`propose_spec`, `propose_theme`, `propose_automation`, `ask`, `explain_limit`), cloud validation, one repair turn, diagnostics loop, usage log (D4), `ModelProvider` seam (D2) with Anthropic, Gemini and OpenAI providers and `fallbackProvider`; `Limiter` and `ProposalStore` seams; `admit` hook for host limits; `staticRegistry` for an in-process conductor |
| `packages/react`           | `BisqueProvider`, `BisqueSlot`, `BisqueNav`/`BisquePage`, Composer with spec, theme and automation proposal cards, `ThemeControls`, SVG renderers, host confirm, intent runner, `ArtifactStore` (memory, localStorage, Supabase; D1), `remoteExecutor`                                                                                                                                               |
| `packages/next`            | `defineBisque` re-export for `bisque.config.ts`; `@bisque/next/server`: `mintBisqueToken`, `createTokenRoute`, CSP helpers; `@bisque/next/query`: `createQueryRoute` for `remoteExecutor`; `@bisque/next/conductor`: `conductorRoute()` mounts the conductor as route handlers                                                                                                                       |
| `packages/cli`             | `bisque init [--agent]`, `introspect --from supabase`, `review [--sign]`, `check`, `push`                                                                                                                                                                                                                                                                                                            |
| `packages/agent-kit`       | `agents.md` + `SKILL.md`: the coding-agent playbook that stops at the review sheet                                                                                                                                                                                                                                                                                                                   |
| `eval`                     | canary seeding, traffic recorder, headless corpus runner, H2 correctness against reference queries, H3 CI test, latency/token report                                                                                                                                                                                                                                                                 |
| `examples/4caster-fixture` | Listing 1 adapted to 4caster's types, a seeded store, the host's write functions, reference drafts, the scripted stand-in                                                                                                                                                                                                                                                                            |
| `examples/demo`            | the Vite demo above, with its inspector, playground and end-to-end tests                                                                                                                                                                                                                                                                                                                             |
| `apps/site`                | the website for teams adding Bisque: homepage, simulated sign-up and login, dashboard, documentation                                                                                                                                                                                                                                                                                                 |
| `scripts`                  | the package build and the tarball smoke test                                                                                                                                                                                                                                                                                                                                                         |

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
  - whether the review is signed for _this_ contract hash;
  - whether the Supabase artifacts table is scoped to the tenant. Projects set up before 0.3 are not: `init` writes the upgrade migration.
- **`push`** refuses an unsigned or stale review, then sends names and schemas only.

## Invariants (C.6) and where they are tested

| #   | Invariant                                                                 | Test                                                                                 |
| --- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 1   | No record value reaches the conductor (except `share` fields and buckets) | `eval/test/custody.test.ts` (canaries, H3 = 0), `packages/react/test/flows.test.tsx` |
| 2   | The conductor has no write or save tool                                   | `packages/conductor/test/conductor.test.ts`                                          |
| 3   | Host validation is the authority                                          | composer re-validates every proposal; `flows.test.tsx`, `spec.test.ts`               |
| 4   | Descriptions come from code                                               | `spec.test.ts` describer snapshot; composer renders only `describeDraft`             |
| 5   | Writes only through declared intents with schema-checked args             | `packages/react/test/intents.test.ts`                                                |
| 6   | Confirm is host-rendered with exact args                                  | `intents.test.ts`, `flows.test.tsx` (Flow B)                                         |
| 7   | No CSS, URLs or HTML in specs; typed theme tokens                         | `spec.test.ts`, `theme.ts`                                                           |
| 8   | Every change is a revision; undo writes forward                           | `ArtifactStore.saveRevision` compare-and-set; `provider.revert`                      |

## Milestones (C.5)

|        | Status                                                                                                                                                                                                            |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M0     | ✓ Proposition 1 property test; derived `sales` equals the month table's total on a fixture month                                                                                                                  |
| M1     | ✓ Renderers, describer snapshot, structured rejections. Renders through Bisque's own SVG catalog; hosts can pass their own components (`renderers`, I4). Wiring 4caster's Recharts happens on the 4caster branch. |
| M2     | ✓ in the demo and tests (A1–A7, A10–A11 equivalents); latency and tokens logged per call type                                                                                                                     |
| M3     | ✓ one confirm for a batch, audit rows carry the artifact id, undeclared or bad-arg intents refused                                                                                                                |
| M4     | ✓ CLI and agent kit. Not yet run against a fresh copy of 4caster by an agent.                                                                                                                                     |
| M5     | ✓ CI canary test, using the scripted stand-in; `pnpm --filter @bisque/eval corpus` runs the same corpus against the real model when a key is set, nightly once the secret is added                                |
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
- **Workflows.** `then` can be a list of up to four steps: intents run in order for each row, then at most one `notify`, last, which reports the rows every step succeeded for (_"add each overdue invoice to my tasks, flag it, then email me the list"_). A row moves on only when the step before it succeeded. One that fails stays in `state.progress` and resumes at the failed step on the next run, so earlier steps are not repeated, and it counts as reported only once every step has run. A handler that throws counts as a failed step, and when the message fails after the intents ran, the rows wait for the message alone, so no intent runs twice.
- **Proposing.** The conductor has a propose-only tool for this, `propose_automation`, and sends the automation format only to hosts that declare automations. The composer turns it on per request (`automations: true`) when the host passes `onAutomationApply` and the role may automate. The card text comes from `describeAutomation`, and the preview shows what matches today, on the user's data, in the browser.
- **Saving and running.** On Apply the provider calls `onAutomationApply(automation, { replaces })`; the host stores it for the user. The host's scheduler calls `runAutomation` from `@bisque/spec` for each one, as its owner: it re-validates against today's contract and role (a rule that no longer fits is marked `broken`), decides whether it is due (`isDue`, catching up once after a missed tick), loads only the touched resources through the host's loader and runs the query (or hands it to the host's `query`, such as `serveSql`, to run in the database), and calls the host's `notify` or `act`. It returns the state to store: last run, status, and the keys already reported.
- **Custody and safety.** Rows never reach the model. A channel always delivers to the automation's owner; the model can name a channel but never an address. An intent can run unattended only with `automate: true`, and `defineBisque` refuses that for `confirm`, `destructive` and `money` intents. One run reports or acts on at most 50 rows, and an intent action at most the intent's `batch`.

## Not in v1 (C.2)

Not yet built:

- L2 patches and L3 code artifacts (with their sandbox origin);
- extension points;
- `disclose: "aggregate"`;
- adapters for databases other than Postgres and SQLite (`serveSql` covers those two);
- billing.

Views still run only while open: the spec validator rejects `schedule`, `channel`, `cron` and `notify` in a view and points at automations instead. No Vendo code was copied, so there is no `NOTICE` yet (D6). The host confirm follows its approval-card idea (labels and display formats per argument) in original code.

## Open questions for George (C.8)

1. Access to the 4caster repository and a non-production Supabase project for the integration branch.
2. Whether Canon (`curia`) code can be extracted for the L3 bridge and manifest gate. (Canon now runs on Bisque L1; its old sandbox code is in its git history if L3 wants it.)
3. Model and provider for the conductor. The default is `claude-opus-5-5` with server-side fallbacks, behind the `ModelProvider` seam. `BISQUE_MODEL` overrides it.
4. Who signs the 4caster review sheet.
