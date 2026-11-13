# Installing Bisque into a host app (for coding agents)

You are installing Bisque into this repository. Bisque lets the app's users
add views and tools by asking for them. The **contract** you draft is the
security boundary between the app's data and a model. You may draft it.
**You may not sign it.** Your work ends at a review sheet that a named
person reads and signs.

Follow the steps in order. Run every command from the repository root. When
a step says STOP, stop and report to the developer.

## Rules that never bend

1. Never put record values in the contract: no product names, prices,
   customer names or example rows. The only exception is a field marked
   `values: "share"`, and you may only _propose_ one in your report. Do not
   add it yourself.
2. Every write is an intent that calls an **existing** host function. Do not
   write new database code for an intent. If the write lives inline in a
   component, extract it into a shared function, and make the component and
   the intent both call it (step S4).
3. An intent that writes money, deletes, or cannot be undone gets
   `policy: "confirm"`, plus `money: true` or `destructive: true`. Never
   `silent`. `bisque review` refuses to sign otherwise.
4. If the app shows a number users rely on, such as a total, a price in
   force or a forecast, expose it as a `derived` resource that calls the
   app's own function. Never re-derive it in the contract. Add a fixture
   check that compares it with the number the app's screen shows.
5. Exclude system tables, auth and profile tables, storage paths, tokens and
   anything internal. If in doubt, exclude it and list it in your report.
6. Do not run `bisque review --sign` or `bisque push`, and do not commit a
   `bisque.review.json`.

## S1: scaffold

Install the CLI first, as a dev dependency of the app (from wherever the
SDK comes from: the registry, or vendored tarballs), and only ever run it
with `npx --no bisque` or a package script. A different, unrelated package
named `bisque` exists on the public npm registry: plain `npx --no bisque`
without a local install downloads and runs _that_.

```bash
npx --no bisque init --agent   # prints the plan as JSON; read it first
npx --no bisque init
```

Install the packages the plan lists. Fill nothing in `.env.local`: the
developer copies the keys from the dashboard.

## S2: draft the contract

```bash
npx --no bisque introspect --from supabase
```

Open the generated `bisque.config.ts`. For every line marked
`TODO(review)` or `⚠`:

- Describe units and formats in plain words: `.describe("pieces, not boxes")`,
  `.describe("YYYY-MM-01")`. Add `.meta({ label: "..." })` for the word users say.
- Add `glossary` terms for the business words users will type, such as
  "sales" or "key account". Read the UI copy to find them.
- Leave excluded tables and fields excluded.
- Add `cap` to large resources.

## S3: connect data

Bind an executor in the provider. If the app holds its working set in the
browser, use `memoryExecutor(() => store, derived, { subscribe })`. Each
`derived` binding must call the app's own calculation functions.

If the data lives on the server (no client store, or no row-level security
to lean on), use `remoteExecutor` in the browser and `serveQuery` on the
server. The browser sends only the query. The server reads tenant, user and
role from its own session, never from the request, and passes a `load(resource)`
that returns that tenant's rows with an explicit column list. Write one
loader per contract resource, and add a test that the two lists match.
When tables are too large to load whole, use `serveSql` instead: its
`from(resource)` returns that tenant's rows as an `sql` fragment (a table
with `scopedTable`, or a view), and the query runs in the database.
In Next.js, mount either with `createQueryRoute` from `@bisque/next/query`
and point the browser at it with `remoteExecutor(httpQueryTransport(url))`.
The route's session reader returns `null` for a signed-out user; never let
it fall back to a default tenant. If the contract declares automations, pass
the scheduler the same `load`, or `query` built on `serveSql`.

## S4: intents

For each write users should be able to trigger, find the existing write
path. If it is inline in a component, extract it into `src/lib/actions.ts`
with this shape:

```ts
export async function addNote(input, ctx) {
  // the same code the component ran
  return { id, undo: () => removeNote(id) };
}
```

Change the component to call the extracted function. Declare the intent
with bounded args, for example `z.string().max(500)` or `z.array(...).max(20)`,
plus a policy and human labels.

## S5: session token

Fill `app/api/bisque/token/route.ts` with the real session lookup, tenant
and role mapping. The secret key is read from `process.env` on the server
only.

If the conductor runs inside the app (`conductorRoute` from
`@bisque/next/conductor`), serve the contract with `staticRegistry` and
`requireSignature: true` in production. Keep open proposals in the app's
database (`ProposalStore`), because serverless instances share no memory.
Use `admit` for plan checks and daily caps.

## S6: provider, slots, context

Wrap the app shell in `<BisqueProvider>`. Put `<BisqueSlot id="..." context={{...}} />`
where views may appear, and pass page context from the component that owns
it (for example the month a tab shows). Declare each slot and context key in
the contract. Add `<BisqueNav slot="nav.primary">` if the app has a sidebar.

## S7: theme

Bisque's own chrome reads `--bq-accent`, `--bq-surface`, `--bq-ink`,
`--bq-radius` and `--bq-font`. Either pass `chrome={...}` with values, or
pass `chrome={{}}` and set those variables in the app's stylesheet from its
own tokens, so the chrome follows the app's theme.

The contract's `theme` tokens are the settings users may change by asking.
Declare the app's real theme settings there (with labels), pass their
current values as `theme`, and implement `onThemeApply` with the app's own
validation and persistence. Use values only, never CSS text.

## S8: packaging (hosts outside the monorepo)

Run `pnpm run pack` in the Bisque repository and vendor the tarballs. If
you re-pack the same version, delete the `@bisque/*` entries from the
lockfile first. npm otherwise keeps the old integrity hash and the old
code.

## S10: CI

Add `npx --no bisque check --artifacts <export>` to CI, and `npx --no bisque push`
on deploy.

## STOP: review

```bash
npx --no bisque review
npx --no bisque check
```

Report to the developer:
- the review sheet, verbatim;
- every field you excluded, and every field you think could be `values: "share"`;
- every derived resource and its fixture result;
- every inline write you extracted, with file and line.

Then ask them to read the sheet and run `npx --no bisque review --sign "<their name>"`.
