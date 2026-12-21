# Session tokens

The composer never holds your secret key. It asks a route on your own origin for a short-lived token, and sends that to the conductor. The token says who the user is, which tenant they belong to, and what role they have.

## Mint a token

```ts
import { mintBisqueToken } from "{{scope}}/next/server";

export async function POST() {
  const session = await getSession();
  if (!session) return new Response(null, { status: 401 });
  return mintBisqueToken({
    secret: process.env.{{secretKey}}!,
    app: "your-app-id",
    tenant: session.workspaceId,
    user: session.userId,
    role: session.role,
    locale: session.locale,
    ttl: 900,
  });
}
```

| Option   | Required | Notes                                                                  |
| -------- | -------- | ---------------------------------------------------------------------- |
| `secret` | Yes      | Your secret key. Server only                                           |
| `app`    | No       | Your app id. Defaults to `{{env}}APP`                                  |
| `tenant` | Yes      | Your workspace or organization id. Limits and budgets count per tenant |
| `user`   | Yes      | A stable user id. Use an opaque id rather than an email address        |
| `role`   | Yes      | Checked against the contract's `roles`                                 |
| `locale` | No       | The user's language                                                    |
| `ttl`    | No       | Seconds. Defaults to 900, and is held between 60 and 3600              |

The route responds with `{ token, expiresAt }` and `cache-control: no-store`.

## Or build the route from a session reader

```ts
import { createTokenRoute } from "{{scope}}/next/server";

export const POST = createTokenRoute(async (req) => {
  const session = await getSession(req);
  return session ? { app: "your-app-id", tenant: session.workspaceId, user: session.userId, role: session.role } : null;
});
```

Returning `null` answers with a 401. The secret comes from `{{secretKey}}` unless you pass `{ secret }` as the second argument.

## How the client uses it

`httpConductorClient` caches the token until shortly before it expires. Calls made while one is being fetched share it. If the conductor answers 401, the client gets a fresh token and retries once. If your route answers 401, the composer tells the user.

## Content Security Policy

If you send a CSP header, allow the composer's calls to the conductor:

```ts
import { bisqueCsp, mergeCsp } from "{{scope}}/next/server";

const csp = mergeCsp(existingHeader, bisqueCsp({ conductorUrl: "https://your-conductor.example.com" }));
```

`bisqueCsp` also adds `'wasm-unsafe-eval'` to `script-src`, because any user can type `/turbo` in the composer to turn on Bisque Turbo, and the interpreter that runs its code is WebAssembly. It allows WebAssembly only, not `eval` or inline scripts, and nothing else is loaded: the interpreter ships inside the package. If your header does not restrict scripts at all, nothing is added. If you cannot allow WebAssembly, set `turbo: false` in your contract and pass `turbo: false` here.

The conductor also has to list your site in its allowed origins.
