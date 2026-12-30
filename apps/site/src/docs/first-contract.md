# Your first contract in 10 minutes

This guide builds the smallest complete {{name}} setup in an empty folder: a contract, a conductor, and a script that plays your app. A user asks for a view, the conductor proposes one, your side checks it and runs it on your own data. You'll also see what the model receives and what it never does.

You need Node 20 or later. You don't need a framework, a database or a model key: the conductor answers with a **scripted stand-in**, a few rules that return the same tool calls a model would. When it all works, the [quickstart](/docs/quickstart) puts the same pieces into a Next.js app.

## 1. Make a project

```bash
mkdir first-contract && cd first-contract
npm init -y && npm pkg set type=module
npm i {{scope}}/contract {{scope}}/core {{scope}}/ir {{scope}}/spec {{scope}}/conductor @hono/node-server
npm i -D {{scope}}/cli tsx
```

Always run the CLI as `npx --no {{cli}}`. The plain name `{{cli}}` on npm belongs to an unrelated package, and `--no` stops npx from downloading it.

## 2. Write the contract

The contract says what views may read, what they may do and where they may appear. Our app has customers and invoices. Save this as `{{config}}`:

```ts
import { defineBisque, ref, z } from "{{scope}}/contract";

export default defineBisque({
  app: "invoices-demo",
  version: "0.1.0",
  glossary: {
    overdue: "An invoice whose due_date is before today and whose status is not paid.",
  },
  resources: {
    customers: {
      label: "customers",
      fields: {
        id: z.string(),
        name: z.string().meta({ label: "customer" }),
      },
      // Customer names may go to the model, so it can match "Acme" to a record.
      values: { name: "share" },
    },
    invoices: {
      label: "invoices",
      fields: {
        id: z.string(),
        customer_id: ref("customers"),
        number: z.string().meta({ label: "invoice number" }),
        amount: z.number().meta({ label: "amount", unit: "EUR" }),
        due_date: z.string().date().meta({ label: "due date" }),
        status: z.enum(["draft", "sent", "paid"]).describe("paid once the money arrives"),
      },
      cap: 5000,
    },
  },
  intents: {
    "invoice.remind": {
      describe: "Email the customer a payment reminder for one invoice",
      label: "Send reminder",
      args: z.object({ invoiceId: z.string() }),
      policy: "confirm",
      batch: 20,
    },
  },
  slots: {
    "home.main": { accepts: ["spec"], size: "wide", label: "on the home page" },
  },
});
```

- **Resources** are what views can read. `ref("customers")` declares a reference, and queries can only join along references.
- **`values: "share"`** is the one place record values go to the model. Here, only customer names do.
- **Intents** are the only way a view can change anything. `confirm` means your app shows its own dialog first. This guide doesn't run one; the [React guide](/docs/react) does.
- **Slots** are the places in your app where views may appear.

[The contract](/docs/contract) lists everything else it can declare: page context, derived resources, navigation, theme tokens and automations.

## 3. Read it and sign it

```bash
npx --no {{cli}} review
```

The review sheet lists what the contract exposes. **SHARED WITH MODEL** should show only `customers.name`. When it reads right, sign it with your name:

```bash
npx --no {{cli}} review --sign "Your Name"
npx --no {{cli}} check
```

Signing writes `{{reviewFile}}`, tied to this exact contract. Change one field and `check` fails until someone signs again. In CI, `check` is the gate.

## 4. Add some data

Your app already has its records. For this guide, save a few as `data.ts`:

```ts
const daysFromNow = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

export const store = {
  customers: [
    { id: "c1", name: "Acme Bakery" },
    { id: "c2", name: "Brightside Cafe" },
    { id: "c3", name: "Corner Deli" },
  ],
  invoices: [
    { id: "i1", customer_id: "c1", number: "INV-1001", amount: 1240.5, due_date: daysFromNow(-20), status: "sent" },
    { id: "i2", customer_id: "c1", number: "INV-1002", amount: 310, due_date: daysFromNow(-3), status: "sent" },
    { id: "i3", customer_id: "c2", number: "INV-1003", amount: 875.25, due_date: daysFromNow(-41), status: "sent" },
    { id: "i4", customer_id: "c2", number: "INV-1004", amount: 99, due_date: daysFromNow(-10), status: "paid" },
    { id: "i5", customer_id: "c3", number: "INV-1005", amount: 4100, due_date: daysFromNow(12), status: "sent" },
  ],
};
```

## 5. Start a conductor

The conductor is a separate service that talks to the model. Its tools can only propose: it has no way to save or change anything. Save this as `conductor.ts`:

```ts
import { appendFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import { createConductorApp, memoryRegistry, ScriptedProvider, toolUse } from "{{scope}}/conductor";

// A stand-in for the model: a few rules, not a model. It receives exactly
// what a real model would, and answers with the same tool calls.
const model = new ScriptedProvider((req) => {
  // Keep a copy of everything the "model" receives, so you can inspect it.
  appendFileSync("model-inbox.log", `${JSON.stringify(req)}\n`);
  // On a repair turn the host's rejection comes back as the tool's error result.
  if (req.callType === "repair") return [{ type: "text", text: "The stand-in can't repair drafts. The host's problems are in model-inbox.log." }];
  const last = req.messages.at(-1)?.content.find((b) => b.type === "text");
  const said = last && last.type === "text" ? (last.text.split("User: ").at(-1) ?? "").toLowerCase() : "";

  if (said.includes("delete")) {
    return [toolUse("explain_limit", { message: "This app doesn't let added views delete invoices.", capability: "delete invoices", nearest: "A table of paid invoices" })];
  }
  if (said.includes("overdue")) {
    return [
      toolUse("propose_spec", {
        draft: {
          kind: "spec",
          body: {
            component: "bar",
            title: { en: "Overdue amount by customer" },
            data: {
              scan: "invoices",
              join: [{ on: "customer_id", to: "customers" }],
              where: [
                ["status", "!=", "paid"],
                ["due_date", "<", { today: 0 }],
              ],
              groupBy: ["customers.name"],
              measures: [{ sum: "amount", as: "overdue" }],
              orderBy: [["overdue", "desc"]],
              limit: 50,
            },
            encode: { x: "customers.name", y: "overdue" },
          },
          manifest: { reads: ["invoices", "customers"], acts: [] },
          placement: { slot: "home.main" },
        },
      }),
    ];
  }
  return [toolUse("ask", { question: "What would you like to see?", options: ["Overdue invoices by customer", "Invoices due this month"] })];
});

const app = createConductorApp({
  registry: memoryRegistry([{ app: "invoices-demo", secretKey: process.env.{{secretKey}} ?? "sk_dev_only", allowedOrigins: [] }]),
  model,
});
serve({ fetch: app.fetch, port: 8787 });
console.log("conductor (scripted stand-in) on http://localhost:8787");
```

The draft in the `overdue` rule is what a real model sends back: a query over declared resources, a catalog component, and a manifest of exactly what it reads and does.

Run it in a second terminal, in the same folder, and leave it running:

```bash
npx tsx conductor.ts
```

## 6. Push the contract

Back in the first terminal:

```bash
{{secretKey}}=sk_dev_only npx --no {{cli}} push --url http://localhost:8787
```

`push` refuses an unsigned or stale review, and sends names and schemas only. This conductor keeps contracts in memory, so **push again whenever you restart it**. Otherwise you'll get `contract not pushed`.

## 7. Ask for a view

This script plays your app: it mints a token, asks the conductor, checks the answer and runs it. Save it as `ask.ts`:

```ts
import { contractHash, toManifest } from "{{scope}}/contract";
import { signToken } from "{{scope}}/core";
import { memoryExecutor } from "{{scope}}/ir";
import { describeDraft, validateDraft } from "{{scope}}/spec";
import contract from "./{{config}}";
import { store } from "./data.ts";

const CONDUCTOR = "http://localhost:8787";
const prompt = process.argv.slice(2).join(" ") || "overdue invoices by customer";

const manifest = toManifest(contract);
const hash = await contractHash(manifest);
const executor = memoryExecutor(() => store);

// 1. Your server mints a short-lived token for the signed-in user.
const token = await signToken({ app: manifest.app, tenant: "workspace-1", sub: "user-1", role: "member" }, process.env.{{secretKey}} ?? "sk_dev_only");

// 2. The composer sends the words, the page context and the shared values. No rows.
const request = {
  prompt,
  context: { slot: "home.main", locale: "en", values: {} },
  contract: { app: manifest.app, version: manifest.version, hash },
  sharedValues: { "customers.name": await executor.distinct("customers", "name") },
};
const res = await fetch(`${CONDUCTOR}/v1/propose`, {
  method: "POST",
  headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  body: JSON.stringify(request),
});
const answer = await res.json();
if (answer.type !== "proposal") {
  console.log(answer);
  process.exit(0);
}

// 3. Your app validates the proposal again. Its verdict is the one that counts.
const checked = validateDraft(answer.draft, manifest, { role: "member" });
if (!checked.ok || !checked.draft) {
  console.log("Rejected:", checked.problems);
  process.exit(1);
}

// 4. Code, not the model, describes what the view does.
const about = describeDraft(checked.draft, manifest, { locale: "en" });
console.log(`\n${about.title}\n${about.lines.join("\n")}\nReads: ${about.reads.join(", ")}\n`);

// 5. The query runs here, on your data.
const result = await executor.run(checked.draft.body.data, { manifest });
console.table(result.rows);
```

Then ask:

```bash
npx tsx ask.ts "overdue invoices by customer"
```

You get the description your app would show on the proposal card, and the rows the chart would draw: Acme Bakery at 1550.5 and Brightside Cafe at 875.25. Corner Deli's invoice isn't due yet, and Brightside's paid one is left out.

In a real app, `BisqueProvider` and `BisqueSlot` from `{{scope}}/react` do steps 2 to 5 and draw the chart, with an **Apply** button that saves it. See [the React guide](/docs/react).

## 8. Check what the model saw

Every request the stand-in received is in `model-inbox.log`:

```bash
grep -c "Acme Bakery" model-inbox.log
grep -c "INV-1001" model-inbox.log
grep -c "1240.5" model-inbox.log
```

The customer name is there, because you shared it. The invoice number and the amount are not: `grep -c` prints `0` for both. The query ran in `ask.ts`, and its rows never went to the conductor. The same is true with a real model.

## 9. Ask for something the contract doesn't allow

```bash
npx tsx ask.ts "delete all paid invoices"
npx tsx ask.ts "make it nicer"
```

The first answer is a `limit`: there is no intent that deletes, so nothing a view does can delete. A real model also names the nearest thing it can build. The second is an `ask`, a clarifying question with options.

## 10. Break a proposal on purpose

In `conductor.ts`, change `groupBy: ["customers.name"]` to `groupBy: ["customers.email"]`, a field the contract doesn't declare. Restart the conductor, push again, and ask:

```bash
{{secretKey}}=sk_dev_only npx --no {{cli}} push --url http://localhost:8787
npx tsx ask.ts "overdue invoices by customer"
```

The conductor checks every proposal against your contract. It sent this one back to the model once, with the problems, and the stand-in can't fix it. The last line of `model-inbox.log` shows what the model was told:

```text
The host rejected this proposal:
- body.data.groupBy.0: "email" is not a field of customers (fields: id, name)
```

A real model usually fixes its draft on that one repair turn. If a broken proposal ever got through, `validateDraft` in your app would refuse it too. Change the field back when you're done.

## Next

- **Use a real model.** Replace the stand-in with `new AnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY })` from `{{scope}}/conductor`, or run the packaged conductor. See [Operations](/docs/operations).
- **Put it in your app.** The [quickstart](/docs/quickstart) adds the token route, the provider and a slot to a Next.js app.
- **Let views act.** Add an `actionTable` that calls `invoice.remind`, and see the host's confirm in [the React guide](/docs/react).
