# Quickstart

This adds one slot to one page of a Next.js app that uses Supabase. Other React hosts work the same way, but `init` can't generate as much for them, and `introspect` only reads Supabase migrations in this version.

Before you start, [create an account](/signup) and add an app. Its page in the dashboard has a checklist that links back to each step here.

> **Packages aren't published yet.** They stay private until the product name is cleared. For now, build tarballs from the repository with `pnpm build`, run `pnpm pack` in each package you need, and install the `.tgz` files.

> **There's no hosted conductor yet.** Dashboard keys are placeholders, and `{{conductorUrl}}` is a reserved address. To try this end to end, [run your own conductor](/docs/operations#run-a-conductor) and use the secret you give it.

## Scaffold and install

```bash
npx {{cli}} init --agent   # prints the plan as JSON, and changes nothing
npx {{cli}} init
```

`init` adds `{{config}}`, a token route, empty environment keys and a migration for the artifacts table. Then install the packages the plan lists.

Using a coding agent? Give it the playbook in `{{scope}}/agent-kit`. It can do most of this guide, and it's told to stop at the review sheet.

## Add your keys

Copy these into `.env.local` from your app's page in the dashboard:

```bash
{{publishableKey}}=pk_...
{{secretKey}}=sk_...
```

The secret key must only ever be read on your server.

## Draft the contract

```bash
npx {{cli}} introspect --from supabase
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
    <BisqueProvider
      config={contract}
      executor={executor}
      store={store}
      conductor={conductor}
      identity={{ tenant: user.workspaceId, user: user.id, role: user.role, locale: "en" }}
    >
      <HomePage />
      <BisqueSlot id="home.main" />
    </BisqueProvider>
  );
}
```

The slot id must be declared in the contract. [The React guide](/docs/react) covers page context, intents and theming.

## Read and sign the review sheet

```bash
npx {{cli}} review
```

The sheet shows everything the contract exposes. Read it, and pay most attention to **SHARED WITH MODEL**. Then sign it with your own name:

```bash
npx {{cli}} review --sign "you@yourcompany.com"
```

A person should do this, not an agent. Signing writes `{{reviewFile}}`, tied to this exact contract. Any later change to the contract needs a new signature.

## Push the contract

```bash
npx {{cli}} check
npx {{cli}} push --url https://your-conductor.example.com
```

`push` refuses an unsigned or stale review. It sends names and schemas only. Your users can now open the composer, and the slot will show what they save.

Add `npx {{cli}} check` to CI next. See [Review and CI](/docs/review).
