# Automations

Automations are rules your app runs by itself, on a schedule: _"email me when a critical card has been open for more than a week"_, _"every Monday, add overdue invoices to my tasks"_. The model proposes the rule. Your server stores it, runs it as its owner and delivers the result, and your rows never reach the model.

They're off until the contract declares them.

## Turn them on

```ts
defineBisque({
  // …
  intents: {
    "task.add": { policy: "toast-undo", args: z.object({ card_id: id }), automate: true },
  },
  automations: {
    cadence: "day", // how often your scheduler ticks: "day" or "hour"
    channels: { email: { label: "email", describe: "an email to the member's own sign-in address" } },
    timeZone: "Europe/Bucharest", // schedules are read in this zone (default UTC)
    maxPerUser: 20,
    roles: ["member", "admin"], // who may create them (default: everyone)
  },
});
```

- **Channels** name the ways your app can reach a user, such as email, a push notification or an in-app inbox. A channel always delivers to the automation's owner: the model can pick a channel but can never write an address.
- **`automate: true`** lets an intent run with nobody clicking. `defineBisque` refuses it on `confirm`, `destructive` and `money` intents, and the review sheet marks every automatable intent as risky.

## What a rule is

An automation is data, like a spec:

| Field      | What it holds                                                                                                   |
| ---------- | --------------------------------------------------------------------------------------------------------------- |
| `schedule` | `day`, `weekday`, `week` with `on`, `month` with `day`, or `hour`. An `at` hour only when `cadence` is `"hour"` |
| `data`     | A query, in the same format as a view's. No params: relative dates use `{ "today": n }`                         |
| `when`     | `rows`: only when there's something to report. `always`: a digest every time                                    |
| `repeat`   | `new`: report each row once, by its `key`. `all`: every matching row every time                                 |
| `columns`  | What a message shows, 1 to 8 columns                                                                            |
| `then`     | One step, or a workflow (see below)                                                                             |
| `manifest` | What it reads, the intents it calls and the channel it uses, checked against the steps                          |

The card the user approves is written by code from the rule (`describeAutomation`), and its preview runs the query on the user's data, in the browser.

## Workflows

`then` can be a list of up to four steps. Intents run in order for each row, then at most one `notify`, which must come last:

```json
"then": [
  { "intent": "note.add", "args": { "productId": { "field": "product_id" }, "body": { "template": "Expires {expiry_date}" }, "kind": { "literal": "general" } } },
  { "notify": "email" }
]
```

- **A row moves on only when the step before it succeeded.** One that fails is kept in `state.progress` and resumes at the failed step on the next run, so earlier steps don't run twice. A handler that throws counts as a failed step. If the message fails after the intents ran, those rows wait for the message alone.
- **The message lists only the rows every step finished.** A row counts as reported once all its steps have run.
- **One run takes at most 50 rows**, and no more than the smallest `batch` of the intents it calls.

## Save them

Pass `onAutomationApply` to the provider. The composer offers automations only when you do, and only to roles the contract allows:

```tsx
<BisqueProvider
  // …
  onAutomationApply={async (automation, { replaces }) => {
    const r = await saveAutomation(automation, replaces); // your server action
    return r.ok ? { ok: true, id: r.id } : { ok: false, message: r.message };
  }}
>
```

On your server, validate again with the session's role before you store anything. The validator is the authority, not the browser:

```ts
import { validateAutomation } from "{{scope}}/spec";

const v = validateAutomation(raw, manifest, { role: session.role });
if (!v.ok) return { ok: false, message: v.problems.map((p) => p.message).join("; ") };
```

To let a user revise a saved rule, open the composer with it: `openComposer({ context: {}, automation: { id, automation } })`. Apply then passes `replaces: id`.

## Run them

Call `runAutomation` from your scheduler (a cron route, a queue worker) for each saved rule, as its owner:

```ts
import { runAutomation } from "{{scope}}/spec";

const out = await runAutomation(
  { id: row.id, role: ownerRole, automation: row.automation, createdAt: row.createdAt, state: row.state },
  {
    manifest,
    load: (resource) => loadRowsFor(owner, resource), // scoped and capped, as for serveQuery
    notify: (message) => sendEmail(owner.email, message), // always the owner
    act: (intent, args) => runIntentAs(owner, intent, args),
  },
);
await saveState(row.id, out.state);
if (out.alert) await tellOwner(owner, out.alert);
```

- **It checks whether the rule is due** (`isDue`). A missed tick catches up once, not once per missed slot. Pass `force: true` for a "Run now" button.
- **It validates the rule again** against today's contract and the owner's role. A rule that no longer fits is marked `broken` and does nothing.
- **It loads only what the query touches**, through your loader. For tables too large to load, pass `query` instead of `load`, and the query runs in your database:

  ```ts
  query: (ir, { today }) => serveSql({ ir, today }, { manifest, role: ownerRole, from: (r) => scopedTable(r, { tenant_id: owner.tenant }), query: sqlFor(db) }),
  ```

  `today` is the date in the contract's time zone, so `{ today: -7 }` means the same week whichever server runs the rule.
- **It returns the state to store:** last run, status (`sent`, `acted`, `quiet`, `broken` or `error`), the keys already reported and workflow progress.

## Tell owners when something breaks

`out.alert` is set once per episode: when a rule turns `broken`, and when it has failed three runs in a row (`ALERT_AFTER_FAILURES`). Deliver it to the owner however you like. It isn't sent on the rule's own channel, because a rule that only runs intents has none.

Every message you send should link to where the user manages their automations, and should offer a way to pause the rule.
