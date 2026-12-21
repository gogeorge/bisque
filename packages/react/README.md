# @bisquejs/react

BisqueProvider, BisqueSlot, Composer, renderers and intent runner.

Part of [Bisque](https://github.com/gogeorge/bisque): contract-bounded, end-user generative customization for embedded web apps. A host declares a contract; its users ask for views and tools in plain language; a propose-only conductor returns a declarative spec that runs on the user's data in the browser. The model never sees a record.

```bash
npm i @bisquejs/react
```

```tsx
import { memoryExecutor } from "@bisquejs/ir";
import { BisqueProvider, BisqueSlot, httpConductorClient, localStorageArtifactStore } from "@bisquejs/react";

<BisqueProvider
  config={contract}
  executor={memoryExecutor(() => workingSet)}
  store={localStorageArtifactStore()}
  conductor={httpConductorClient({ url: conductorUrl, tokenUrl: "/api/bisque/token" })}
  identity={{ tenant: user.workspaceId, user: user.id, role: user.role }}
>
  <BisqueSlot id="home.main" />
</BisqueProvider>;
```

The composer's proposal cards, SVG renderers (or pass your own), the host-rendered confirm, the intent runner, theme
controls, and `ArtifactStore` in memory, `localStorage` or Supabase. Any user can type `/turbo` in the composer to have the
assistant write code (Bisque Turbo); `TurboView` runs code artifacts through `@bisquejs/turbo`. Needs React 18 or newer.

Every Bisque package shares one version; see the [changelog](https://github.com/gogeorge/bisque/blob/main/CHANGELOG.md). Documentation lives in the
[repository](https://github.com/gogeorge/bisque#readme).

MIT © Crasi
