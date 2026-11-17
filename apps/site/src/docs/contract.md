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
- **`values: { name: "share" }`** lets this field's real values reach the model, so it can match "Alder Foods" to a real account. It's the one way records cross the boundary, and it's shown on the review sheet. Use it only for lookup names you'd be comfortable sending.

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

## Metrics

Declare the numbers people ask for by name. Without metrics, every view rebuilds "sales" from fields, and two views of the same number can quietly disagree. With them, the model measures `{ "metric": "sales_value" }` and every view gets your definition.

```ts
metrics: {
  sales_value: { label: "sales value", resource: "sales", agg: "sum", field: "value", format: "money" },
  pieces_sold: { label: "pieces sold", resource: "sales", agg: "sum", field: "qty_pieces" },
  avg_price: { label: "average price per piece", ratio: ["sales_value", "pieces_sold"], format: "money" },
  open_orders: { label: "open orders", resource: "orders", agg: "count", field: "*", where: [["status", "in", ["new", "picking"]]] },
},
```

- **An aggregate metric** is `sum`, `avg`, `min`, `max`, `count` or `countDistinct` of one field. `count` of `"*"` counts rows.
- **`where`** narrows which rows count toward the metric, with plain values only, so the metric means the same on every page. The query's own filters (this month, this customer) still apply.
- **A ratio** divides two aggregate metrics of the same resource. Each part also comes back as its own column (`<name>_numerator`, `<name>_denominator`).
- **Where definitions are checked.** `defineBisque`, `bisque push` and the review sheet check every definition. The sheet lists each one for the signer.
- **Cards say so.** A view's card says the number is "as the app defines it". When a view works a number out by hand on data you defined metrics for, its proposal card says so under **Worth checking**.

Queries can also filter one measure on its own (`{ "sum": "qty", "as": "returned", "where": [["status", "=", "returned"]] }`), next to measures over all rows. Metrics use this underneath. It runs the same way in the browser and in SQL.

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

## Roles

`roles` narrows what each role may read and do. The role comes from your session token, and your app applies it when it validates each proposal.

## Versioning

Bump `version` when the contract changes. To rename a field without breaking saved views, add `.meta({ renamedFrom: "old_name" })` to the new field, and saved specs migrate automatically. `{{cli}} check` reports the rest. See [Review and CI](/docs/review).
