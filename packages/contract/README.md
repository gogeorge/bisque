# @bisquejs/contract

Host contract: defineBisque, ref(), derived(), manifest, hashing, diff, reference text.

Part of [Bisque](https://github.com/gogeorge/bisque): contract-bounded, end-user generative customization for embedded web apps. A host declares a contract; its users ask for views and tools in plain language; a propose-only conductor returns a declarative spec that runs on the user's data in the browser. The model never sees a record.

```bash
npm i @bisquejs/contract
```

```ts
import { defineBisque, ref, derived, z } from "@bisquejs/contract";

export default defineBisque({
  app: "acme",
  version: "1.0.0",
  resources: {
    invoices: { label: "invoices", fields: { id: z.string(), total: z.number(), customer: ref("customers") } },
  },
  slots: { main: { accepts: ["spec"], label: "main" } },
});
```

Also `toManifest` (what the conductor is allowed to see: names and schemas, never records), `contractHash`, and the
semver diff that `bisque check` reads, including `renamedFrom` migration. Code artifacts (Bisque Turbo, `/turbo` in the
composer) are on for every user unless the contract says `turbo: false`; `canTurbo(manifest)` tells you which.

Every Bisque package shares one version; see the [changelog](https://github.com/gogeorge/bisque/blob/main/CHANGELOG.md). Documentation lives in the
[repository](https://github.com/gogeorge/bisque#readme).

MIT © Crasi
