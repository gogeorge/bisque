# Review and CI

The CLI keeps a person accountable for what the contract exposes, and stops later changes from quietly breaking saved views.

## Commands

| Command                                                                    | What it does                                                            |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `{{cli}} init [--agent] [--dry-run]`                                       | Scaffolds the config, token route, environment keys and artifacts table |
| `{{cli}} introspect --from supabase [--out file]`                          | Drafts the contract from `supabase/migrations/*.sql`                    |
| `{{cli}} review [--sign "name"] [--json]`                                  | Prints the review sheet, and signs it                                   |
| `{{cli}} check [--artifacts file.json] [--accept-breaking] [--write-lock]` | The CI gate                                                             |
| `{{cli}} push [--url url] [--dry-run]`                                     | Publishes names and schemas                                             |

All of them accept `--cwd <dir>` and `--config <file>`.

## The review sheet

```text
{{name}} review sheet: your-app contract 1.3.0 (not yet signed)
EXPOSED             products(6 fields) accounts(3 fields) sales(derived)
SHARED WITH MODEL   accounts.name (values: share)   <- confirm: these values reach the model
INTENTS             note.add        toast-undo     ok
                    campaign.draft  confirm        ok
                    price.set       confirm        ok
DERIVED             sales.value  fixture 2026-09 Σ 106,674.12 = host screen ✓   ok
UNREVIEWED          9 fields without a description or label   <- read
Sign:  {{cli}} review --sign "you@your-app"     (blocks {{cli}} push until signed)
```

Signing writes `{{reviewFile}}`, tied to this contract's hash. It's refused if a money or destructive intent isn't on `confirm`, or if a derived fixture total doesn't match the number your screen shows.

## CI

Add this to your pipeline:

```bash
npx --no {{cli}} check --artifacts export.json
```

It fails on:

- breaking contract changes, compared with `{{lockFile}}`
- saved artifacts that would break, after automatic `renamedFrom` migrations
- unbounded or unconfirmed intents
- derived fixture totals that don't match
- a review that isn't signed for this exact contract

It also reports contract quality.

Run `{{cli}} push` on deploy. It refuses an unsigned or stale review.

## Coding agents

`{{scope}}/agent-kit` includes a playbook for coding agents, which installs {{name}} step by step. An agent may draft the contract, extract inline writes into shared functions and run `review`. It may not sign or push. It stops and hands the sheet to a developer.
