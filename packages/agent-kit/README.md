# @crasi/bisque-agent-kit

SKILL.md and agents.md for coding agents installing Bisque.

Part of [Bisque](https://github.com/gogeorge/bisque): contract-bounded, end-user generative customization for embedded web apps. A host declares a contract; its users ask for views and tools in plain language; a propose-only conductor returns a declarative spec that runs on the user's data in the browser. The model never sees a record.

```bash
npm i @crasi/bisque-agent-kit
```

```bash
npm i -D @crasi/bisque-agent-kit
```

The playbook a coding agent follows to add Bisque to a host app: it may draft the contract, extract inline writes into
shared functions and run `bisque review`, and it is told to stop at the review sheet. A developer signs.

```ts
import { agentsMd, skillMd } from "@crasi/bisque-agent-kit";
```

Both are absolute paths to the installed files, so a host can copy them into its own `agents.md` or skills directory.
The files are also exported directly, as `@crasi/bisque-agent-kit/agents.md` and `@crasi/bisque-agent-kit/SKILL.md`.

Every Bisque package shares one version; see the [changelog](https://github.com/gogeorge/bisque/blob/main/CHANGELOG.md). Documentation lives in the
[repository](https://github.com/gogeorge/bisque#readme).

MIT © Crasi
