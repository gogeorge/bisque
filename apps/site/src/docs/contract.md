# The contract

The contract is the security boundary between your data and a model. It's TypeScript in your repository, reviewed like any other code. Anything it doesn't declare doesn't exist as far as the model and the specs are concerned.

```ts
import { defineBisque, derived, ref, z } from "{{scope}}/contract";

export default defineBisque({
  app: "your-app-id",
  version: "1.0.0",
  locales: ["en"],
  defaultLocale: "en",
  glossary: { sales: "Delivered order value in USD, excluding tax." },
  resources: {
    /* ... */
  },
  intents: {
    /* ... */
  },
  navigation: {
    /* ... */
  },
  context: {
    /* ... */
  },
  slots: {
    /* ... */
  },
  theme: { accent: "color", surface: "color", ink: "color", radius: "length", font: ["sans", "mono"] },
});
```

## Resources

A resource is something specs may read, with the fields they may see.

```ts
accounts: {
  label: "accounts",
  fields: {
    id: z.string(),
    name: z.string().meta({ label: "account" }),
  },
  values: { name: "share" },
},
orders: {
  label: "orders",
  describe: "One delivered order line. Counts in the month it's delivered.",
  fields: {
    id: z.string(),
    account_id: ref("accounts"),
    month: z.string().describe("YYYY-MM-01, first day of the delivery month"),
    units: z.number().meta({ label: "units", unit: "units, not boxes" }),
  },
  cap: 20000,
},
```

- **`ref("accounts")`** declares a reference. Queries can only join along these.
- **`.describe()` and `.meta({ label, unit })`** tell the model what a field means, and give the describer the words to use.
- **`cap`** limits rows per query. Every query must also set its own limit.
- **`values: { name: "share" }`** lets this field's real values reach the model, so it can match "Metro" to a real account. It's the one way records cross the boundary, and it's shown on the review sheet. Use it only for lookup names you'd be comfortable sending.

### Totals only

Some fields are fine as a total but not as single values, such as salaries. Mark them `aggregate`:

```ts
people: {
  fields: { id: z.string(), team: z.string(), salary: z.number() },
  disclose: { salary: "aggregate" },
  discloseOver: { min: 5 },
},
```

Views can then use `salary` only as a sum, an average or a count, and a result over fewer than `min` records (5 unless you say otherwise) is empty. To count something other than rows, name it: `discloseOver: { min: 5, per: "person_id" }`. Read [what this does and doesn't protect](/docs/security#totals-only-fields).

## Derived resources

If your app shows a number people rely on, such as a total or a price in force, don't recalculate it in a query. Declare it as `derived`, and bind it to your app's own function so the numbers can't drift apart.

```ts
sales: derived({
  label: "sales",
  describe: "Order lines valued at the price in force on the delivery date",
  fields: {
    id: z.string(),
    month: z.string().describe("YYYY-MM-01"),
    value: z.number().meta({ label: "sales value", unit: "USD excl. tax" }),
  },
}),
```

## Intents

An intent is a write that a view may trigger. Each one calls a function that already exists in your app.

```ts
"price.set": {
  describe: "Set a sell price from a date.",
  label: "Set price",
  args: z.object({ productId: z.string(), validFrom: z.string().date(), price: z.number().positive() }),
  policy: "confirm",
  money: true,
  fields: { price: { format: "money" }, validFrom: { label: "valid from", format: "date" } },
},
```

| Policy       | What the user sees                                         |
| ------------ | ---------------------------------------------------------- |
| `silent`     | Nothing. Only for reads-like actions with no real effect   |
| `toast-undo` | The action runs, and a notice offers undo                  |
| `confirm`    | A dialog rendered by your app, showing the exact arguments |

Mark anything involving money with `money: true`, and anything hard to reverse with `destructive: true`. `{{cli}} review` refuses to sign if those aren't on `confirm`.

Bound your arguments: `z.string().max(500)`, `z.array(...).max(20)`. Use `batch` for the most items one confirm may cover (it defaults to 1), `rate: { perMinute }` to throttle an intent, and `roles` to restrict who can use it.

## Navigation

Navigation entries let a view open a screen in your app, for example when someone clicks a chart mark. They can't change anything.

```ts
navigation: {
  "open.product": { describe: "Open the product's detail panel", args: z.object({ productId: z.string() }) },
},
```

## Context

Page state that a view may follow, like the month a tab shows. A view reads it as a parameter, and the value comes from your page.

```ts
context: {
  month: { type: z.string().describe("YYYY-MM-01 of the tab being viewed"), pages: ["/"], label: "the month tab" },
},
```

## Slots

A slot is a named place in your UI where views can appear.

```ts
slots: {
  "nav.primary": { accepts: ["page"], label: "in the sidebar" },
  "month.below-table": {
    accepts: ["spec"],
    size: "wide",
    context: ["month"],
    label: "below the month table",
    starters: ["Orders by account", "Lots expiring this month"],
  },
},
```

`label` finishes the sentence shown to users, as in "Placed below the month table". `starters` are suggested prompts for an empty composer.

## Your own screens

Slots add something new to a page. Surfaces and extension points let people change what's already there, by asking.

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

- A **surface** is a list you draw, such as a menu, dashboard cards or table columns. People can hide, rename and reorder its items. Mark the ones that must stay with `required`.
- An **extension point** is the rows of one of your tables. People can add a computed number, a label or a row colour. `row` names a resource, and `returns` is `"number"`, `"text"` or `"tone"`.

Hiding an item only tidies the list. It never takes access away, so keep your own checks. See [drawing them in React](/docs/react#surfaces-and-extension-points).

## Roles

`roles` narrows what each role may read and do. The role comes from your session token, and your app applies it when it validates each proposal.

## Versioning

Bump `version` when the contract changes. To rename a field without breaking saved views, add `.meta({ renamedFrom: "old_name" })` to the new field, and saved specs migrate automatically. `{{cli}} check` reports the rest. See [Review and CI](/docs/review).
