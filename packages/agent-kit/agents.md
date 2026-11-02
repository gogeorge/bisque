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
   `values: "share"`, and you may only *propose* one in your report. Do not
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

```bash
npx bisque init --agent   # prints the plan as JSON; read it first
npx bisque init
```

Install the packages the plan lists. Fill nothing in `.env.local`: the
developer copies the keys from the dashboard.

## S2: draft the contract

```bash
npx bisque introspect --from supabase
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

## S6: provider, slots, context

Wrap the app shell in `<BisqueProvider>`. Put `<BisqueSlot id="..." context={{...}} />`
where views may appear, and pass page context from the component that owns
it (for example the month a tab shows). Declare each slot and context key in
the contract. Add `<BisqueNav slot="nav.primary">` if the app has a sidebar.

## S7: theme

Map the app's accent, surface, ink, radius and font to the contract's
`theme` tokens, and pass `theme={...}` to the provider. Use values only,
never CSS text.

## S10: CI

Add `npx bisque check --artifacts <export>` to CI, and `npx bisque push`
on deploy.

## STOP: review

```bash
npx bisque review
npx bisque check
```

Report to the developer:
- the review sheet, verbatim;
- every field you excluded, and every field you think could be `values: "share"`;
- every derived resource and its fixture result;
- every inline write you extracted, with file and line.

Then ask them to read the sheet and run `npx bisque review --sign "<their name>"`.
