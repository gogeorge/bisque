# Limits and operations

## Default limits

Limits are checked before any model call.

| Limit                                | Default   | Variable                             |
| ------------------------------------ | --------- | ------------------------------------ |
| Requests per minute, per user        | 20        | `{{env}}LIMIT_USER_PER_MINUTE`       |
| Requests per minute, per tenant      | 120       | `{{env}}LIMIT_TENANT_PER_MINUTE`     |
| Model tokens per UTC day, per tenant | 5,000,000 | `{{env}}LIMIT_TENANT_TOKENS_PER_DAY` |
| Request body size                    | 1 MiB     | `maxBodyBytes` option                |

The built-in limiter counts per process, so each instance of the conductor enforces these on its own. To limit across instances, implement the `Limiter` interface over a shared store.

## Responses

| Status | Meaning                                                               | What to do                                   |
| ------ | --------------------------------------------------------------------- | -------------------------------------------- |
| 400    | Bad body, or a value the contract doesn't declare                     | Fix the request                              |
| 401    | Missing, expired or invalid session token                             | The client gets a new token and retries once |
| 403    | The token is for another app, or the proposal belongs to another user | Check your token route                       |
| 404    | Unknown or expired proposal                                           | Ask again                                    |
| 409    | No contract pushed                                                    | Run `{{cli}} push`                           |
| 413    | Request body too large                                                | Reduce the shared values                     |
| 422    | The review was signed for a different contract                        | Sign again, then push                        |
| 429    | Over a limit                                                          | Wait for `Retry-After`                       |
| 503    | The model call failed                                                 | Try again shortly                            |

## Run a conductor

The `{{cli}}-conductor` command starts a single-node conductor, by default on port 8787:

```bash
{{env}}APP=your-app-id \
{{secretKey}}=your-secret \
{{env}}ALLOWED_ORIGINS=https://app.yourcompany.com \
ANTHROPIC_API_KEY=your-provider-key \
npx --no {{cli}}-conductor
```

| Variable                                                | What it does                                                           |
| ------------------------------------------------------- | ---------------------------------------------------------------------- |
| `{{env}}APPS`                                           | A JSON array of `{ app, secretKey, allowedOrigins }`, for several apps |
| `{{env}}APP`, `{{secretKey}}`, `{{env}}ALLOWED_ORIGINS` | The same for one app. Origins are comma-separated                      |
| `ANTHROPIC_API_KEY`                                     | The conductor's own model provider key                                 |
| `{{env}}MODEL`                                          | Chooses the model. See [Choosing a model](#choosing-a-model)           |
| `{{env}}DATA_DIR`                                       | Where pushed contracts and `usage.jsonl` live                          |
| `{{env}}PROPOSALS_DIR`                                  | Keeps open proposals in owner-only files, so they survive a restart    |
| `PORT`                                                  | The port to listen on                                                  |

`GET /health` answers with `{ ok: true, model }`.

## Choosing a model

There is one option per price. Prices are US dollars per million tokens, from Anthropic's price list on 23 December 2026.

| `{{env}}MODEL`   | Model             | Input | Output |
| ---------------- | ----------------- | ----- | ------ |
| `haiku`          | Claude Haiku 5.5  | 0.10  | 0.50   |
| `sonnet`         | Claude Sonnet 5.6 | 2     | 10     |
| `opus` (default) | Claude Opus 5.6   | 4     | 20     |
| `fable`          | Claude Fable 5.2  | 8     | 40     |

- Haiku costs 0.50 and 2.50 when the whole prompt is over 100,000 tokens. A large contract with a long chat can get there.
- Opus 5.6 and Fable 5.2 need 30-day data retention at Anthropic. If you promised your customers zero retention, set a model that allows it by its full id, such as `claude-opus-5-5`.
- Any other model id works too.

## Inside a Next.js app

The conductor can also run in your own deployment, as route handlers. The wire protocol is the same, so the custody boundary doesn't move:

```ts
// app/api/bisque/[...path]/route.ts
import { conductorRoute } from "{{scope}}/next/conductor";
import { staticRegistry } from "{{scope}}/conductor";

export const { GET, POST, OPTIONS } = conductorRoute(async () => ({
  basePath: "/api/bisque",
  registry: staticRegistry([{ app, secretKey, allowedOrigins }], [{ manifest, review }], { requireSignature: true }),
  model,
  proposals: databaseProposalStore,
  admit: (claims) => planAllows(claims.tenant), // a message refuses the turn
}));
```

- **Options are built on the first request**, so `next build` never needs provider keys.
- **`staticRegistry`** serves the contract you ship with the app. With `requireSignature`, it serves it only when the review sheet is signed for that exact contract.
- **`admit`** runs before every model call, for your plan checks and daily caps.
- **On serverless hosts**, pass a `ProposalStore` over your database (`get`, `put`, `delete`) and a `Limiter` over a shared store. Instances share nothing else.

## Several instances

Open proposals only serve the one repair turn after a preview, so losing one costs that turn and nothing else. To share them, point `{{env}}PROPOSALS_DIR` at a shared volume, or implement `ProposalStore`.

## Usage log

The conductor records one JSON line per event:

| Event         | When                                                                |
| ------------- | ------------------------------------------------------------------- |
| `model_call`  | A model call finished, with call type, tokens and latency           |
| `ceiling`     | A user asked for something outside this version, such as a schedule |
| `limited`     | A request was refused by a limit                                    |
| `model_error` | A model call failed, with status and error class only               |

`ceiling` events are worth reading: they show what your users want next.
