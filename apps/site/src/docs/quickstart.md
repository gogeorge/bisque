# Quickstart

This adds one slot to one page of a Next.js app that uses Supabase. Other React hosts work the same way, but `init` can't generate as much for them, and `introspect` only reads Supabase migrations in this version.

New to {{name}}? [Your first contract in 10 minutes](/docs/first-contract) shows the whole idea in an empty folder, with no model key.

> **The packages are on npm**, under the `{{scope}}` scope. Install the ones your plan lists, e.g. `npm i {{scope}}/react {{scope}}/next`, and the CLI with `npm i -D {{scope}}/cli`.

> **You run the conductor.** There's no hosted one yet, and `{{conductorUrl}}` is a reserved address. [Run your own](/docs/operations#run-a-conductor), or mount it in your Next.js app, and use the secret you give it.

## Scaffold and install

```bash
npm i -D {{scope}}/cli
npx --no {{cli}} init --agent   # prints the plan as JSON, and changes nothing
npx --no {{cli}} init
```

`init` adds `{{config}}`, a token route, empty environment keys and a migration for the artifacts table. Then install the packages the plan lists.

Using a coding agent? Give it the playbook in `{{scope}}/agent-kit`. It can do most of this guide, and it's told to stop at the review sheet.

## Add your keys

Add these to `.env.local`. You choose both: the secret is the one your conductor runs with.

```bash
{{publishableKey}}=pk_...
{{secretKey}}=sk_...
```

The secret key must only ever be read on your server.

## Draft the contract

```bash
npx --no {{cli}} introspect --from supabase
```

This replays `supabase/migrations/*.sql` and writes a cautious draft. It leaves out system tables, profiles and internal-looking columns. Then open `{{config}}` and go through each line marked `TODO(review)`:

- Describe units and formats: `.describe("pieces, not boxes")`.
- Add the words your users say: `.meta({ label: "key account" })`, plus `glossary` terms.
- Add a `cap` to large resources.

Don't put record values in the contract. See [The contract](/docs/contract) for everything it can declare.

## Add the token route

Fill in the route that `init` generated, using your own session lookup and role mapping:

```ts
// app/api/bisque/token/route.ts
import { mintBisqueToken } from "{{scope}}/next/server";
import { createClient } from "@/lib/supabase/server";

export async function POST() {
  const { data } = await (await createClient()).auth.getUser();
  if (!data.user) return new Response(null, { status: 401 });
  return mintBisqueToken({
    secret: process.env.{{secretKey}}!,
    app: "your-app-id",
    tenant: "your-workspace-id",
    user: data.user.id,
    role: "member",
    ttl: 900,
  });
}
```

## Add the provider and a slot

Wrap your app shell in the provider, and put a slot where views may appear:

```tsx
import { memoryExecutor } from "{{scope}}/ir";
import { BisqueProvider, BisqueSlot, httpConductorClient, supabaseArtifactStore } from "{{scope}}/react";
import contract from "../{{config}}";

const conductor = httpConductorClient({ url: process.env.NEXT_PUBLIC_CONDUCTOR_URL!, tokenUrl: "/api/bisque/token" });
const executor = memoryExecutor(() => workingSet);
const store = supabaseArtifactStore(supabase);

export function Shell({ user }) {
  return (
    <BisqueProvider config={contract} executor={executor} store={store} conductor={conductor} identity={{ tenant: user.workspaceId, user: user.id, role: user.role, locale: "en" }}>
      <HomePage />
      <BisqueSlot id="home.main" />
    </BisqueProvider>
  );
}
```

The slot id must be declared in the contract. [The React guide](/docs/react) covers page context, intents and theming.

## Read and sign the review sheet

```bash
npx --no {{cli}} review
```

The sheet shows everything the contract exposes. Read it, and pay most attention to **SHARED WITH MODEL**. Then sign it with your own name:

```bash
npx --no {{cli}} review --sign "you@yourcompany.com"
```

A person should do this, not an agent. Signing writes `{{reviewFile}}`, tied to this exact contract. Any later change to the contract needs a new signature.

## Push the contract

```bash
npx --no {{cli}} check
npx --no {{cli}} push --url https://your-conductor.example.com
```

`push` refuses an unsigned or stale review. It sends names and schemas only. Your users can now open the composer, and the slot will show what they save.

Add `npx --no {{cli}} check` to CI next. See [Review and CI](/docs/review).
