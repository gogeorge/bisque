# Security and custody

The design goal is that a model never needs your data to be useful. This page says exactly what crosses the boundary, and what's enforced.

## What reaches the conductor and the model

- **The contract:** names, schemas, descriptions and glossary terms. Never rows.
- **What the user types.** If someone types a customer's name into the composer, it reaches the model, because they chose to send it. Tell your users this if it matters for your data.
- **Page context** you declared, such as the month in view.
- **Shared values:** only fields marked `values: "share"`, and they're listed on the review sheet. Anyone who can name a customer can write these, so each value reaches the model as a quoted JSON string, with control characters removed, under a note that it's data and never an instruction. A name can't add a line to the prompt. Even if the model were misled, it can still only propose a view, which your app checks and the user must apply.
- **Diagnostics:** rough shape information after a preview renders, as count buckets like `13-50`. Never values.

The conductor sends these to its model provider to produce a proposal.

## What stays with you

Every other record value, every query result and every rendered view. The query runs in your user's browser on data your app already gave them, or in your own database through your query route (`serveSql`), scoped to the user's tenant.

## What's enforced

| #   | Rule                                                                    | Where it's tested                                      |
| --- | ----------------------------------------------------------------------- | ------------------------------------------------------ |
| 1   | No record value reaches the conductor, except shared fields and buckets | `eval/test/custody.test.ts`, seeded with canary values |
| 2   | The conductor has no write or save tool                                 | `packages/conductor/test/conductor.test.ts`            |
| 3   | The host's validation has the final say                                 | `flows.test.tsx`, `spec.test.ts`                       |
| 4   | Descriptions come from code                                             | `spec.test.ts`                                         |
| 5   | Writes only go through declared intents with checked arguments          | `packages/react/test/intents.test.ts`                  |
| 6   | Confirm dialogs are rendered by the host, with the exact arguments      | `intents.test.ts`, `flows.test.tsx`                    |
| 7   | No CSS, URLs or HTML in specs                                           | `spec.test.ts`                                         |
| 8   | Every change is a revision, and undo writes forward                     | `ArtifactStore.saveRevision`, `provider.revert`        |

## Access control

Queries run on data your app has already loaded for that user, or on rows your server scopes to them, so {{name}} doesn't widen what they can see. Your existing access rules still decide what's in the browser. Contract `roles` can narrow it further, but they don't replace those rules.

The same goes for writes: intents call your functions, so your server-side checks still apply and should stay in place.

## Keys

- The **secret key** signs session tokens and authorizes `push`. Keep it on your server. If it leaks, rotate it.
- **Rotating without downtime.** Give the conductor the new key as `{{secretKey}}` and the old one in `{{env}}PREVIOUS_SECRET_KEYS` (or `previousSecretKeys` in `{{env}}APPS`). Then deploy the new key to your server. Remove the old key once the tokens it signed have expired, 15 minutes later by default.
- **A separate push key.** Set `{{env}}PUSH_KEY` (or `pushKey`) on the conductor and in CI. From then on only that key can push a contract, and the secret key only signs tokens, so a key leaked from either place can do less.
- **Token claims are checked**, not only the signature: `app`, `tenant`, `sub` and `role` must be non-empty strings, and a token issued more than a minute in the future is refused.
- **Session tokens** last 15 minutes by default, and an hour at most.

## Stored data

- **Artifacts** live in your database and hold specs, never data.
- **Open proposals** hold the user's prompt and shared values until they expire. They're in memory by default. With `{{env}}PROPOSALS_DIR` set, they're owner-only files until then.
- **The usage log** records call types, token counts, latency and limit events. Failed model calls log only a status and error class.

## Checking it yourself

The demo, [hosted](/demo/) and in the repository, has an inspector that lists every request as exact JSON, and scans it against your records. That scan is a development aid, not a guarantee: it skips small whole numbers, round hundreds, years and computed totals.
