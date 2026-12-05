# @crasi/bisque-conductor

Authoring service: propose-only model calls, validation, one repair turn.

Part of [Bisque](https://github.com/gogeorge/bisque): contract-bounded, end-user generative customization for embedded web apps. A host declares a contract; its users ask for views and tools in plain language; a propose-only conductor returns a declarative spec that runs on the user's data in the browser. The model never sees a record.

```bash
npm i @crasi/bisque-conductor
```

```ts
import { AnthropicProvider, createConductorApp, memoryRegistry } from "@crasi/bisque-conductor";

const app = createConductorApp({
  registry: memoryRegistry([{ app: "acme", secretKey: process.env.BISQUE_SECRET_KEY!, allowedOrigins: ["https://acme.example"] }]),
  model: new AnthropicProvider(),
});
```

A Hono app with propose-only tools (`propose_spec`, `propose_theme`, `propose_automation`, `ask`, `explain_limit`),
no write or save tool, cloud validation with one repair turn, per-user and per-tenant limits, and a `ModelProvider`
seam with Anthropic, Gemini and OpenAI providers. Run it as a service with the `bisque-conductor` command, or mount it
in a Next.js app with `@crasi/bisque-next/conductor`.

Every Bisque package shares one version; see the [changelog](https://github.com/gogeorge/bisque/blob/main/CHANGELOG.md). Documentation lives in the
[repository](https://github.com/gogeorge/bisque#readme).

MIT © Crasi
