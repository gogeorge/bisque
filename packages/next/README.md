# @bisquejs/next

Token route, CSP helpers and an in-process conductor route for Next.js hosts.

Part of [Bisque](https://github.com/gogeorge/bisque): contract-bounded, end-user generative customization for embedded web apps. A host declares a contract; its users ask for views and tools in plain language; a propose-only conductor returns a declarative spec that runs on the user's data in the browser. The model never sees a record.

```bash
npm i @bisquejs/next
```

```ts
// app/api/bisque/token/route.ts
import { createTokenRoute } from "@bisquejs/next/server";

export const POST = createTokenRoute(async (req) => {
  const session = await getSession(req); // null answers with a 401
  return session && { app: "acme", tenant: session.workspaceId, user: session.userId, role: session.role };
});
```

```ts
// app/api/bisque/[...path]/route.ts — the conductor in your own deployment
import { AnthropicProvider, staticRegistry } from "@bisquejs/conductor";
import { conductorRoute } from "@bisquejs/next/conductor";

export const { GET, POST, OPTIONS } = conductorRoute(async () => ({
  basePath: "/api/bisque",
  registry: staticRegistry([{ app, secretKey, allowedOrigins }], [{ manifest, review }]),
  model: new AnthropicProvider(),
}));
```

`mintBisqueToken` for your own route, `bisqueCsp`/`mergeCsp` for headers (it allows the code interpreter's WebAssembly unless you pass `turbo: false`), and `defineBisque` re-exported so
`bisque.config.ts` has one import.

Every Bisque package shares one version; see the [changelog](https://github.com/gogeorge/bisque/blob/main/CHANGELOG.md). Documentation lives in the
[repository](https://github.com/gogeorge/bisque#readme).

MIT © Crasi
