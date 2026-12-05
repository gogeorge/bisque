# @crasi/bisque-ir

Query IR, validator and in-memory executor.

Part of [Bisque](https://github.com/gogeorge/bisque): contract-bounded, end-user generative customization for embedded web apps. A host declares a contract; its users ask for views and tools in plain language; a propose-only conductor returns a declarative spec that runs on the user's data in the browser. The model never sees a record.

```bash
npm i @crasi/bisque-ir
```

```ts
import { validateIR, memoryExecutor } from "@crasi/bisque-ir";

const check = validateIR(query, manifest); // declared reads, joins only along refs, a mandatory limit
const executor = memoryExecutor(() => workingSet); // runs on the user's data, in the host's browser
```

`serveQuery` and `serveDistinct` do the same over HTTP for hosts whose data lives on their own server.

Every Bisque package shares one version; see the [changelog](https://github.com/gogeorge/bisque/blob/main/CHANGELOG.md). Documentation lives in the
[repository](https://github.com/gogeorge/bisque#readme).

MIT © Crasi
