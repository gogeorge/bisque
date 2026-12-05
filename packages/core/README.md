# @crasi/bisque-core

Constants, shared types, errors and session tokens.

Part of [Bisque](https://github.com/gogeorge/bisque): contract-bounded, end-user generative customization for embedded web apps. A host declares a contract; its users ask for views and tools in plain language; a propose-only conductor returns a declarative spec that runs on the user's data in the browser. The model never sees a record.

```bash
npm i @crasi/bisque-core
```

```ts
import { signToken, verifyToken, PRODUCT, pkg } from "@crasi/bisque-core";

const token = await signToken({ app: "acme", tenant: "t1", sub: "u1", role: "member" }, process.env.BISQUE_SECRET_KEY!);
const claims = await verifyToken(token, process.env.BISQUE_SECRET_KEY!);
```

HS256 session tokens, the error classes every package throws, count buckets, hashing, and the one place the product's
name, package scope, CLI binary, env prefix and domains are spelled (`PRODUCT`, `ENV`, `pkg`).

Every Bisque package shares one version; see the [changelog](https://github.com/gogeorge/bisque/blob/main/CHANGELOG.md). Documentation lives in the
[repository](https://github.com/gogeorge/bisque#readme).

MIT © Crasi
