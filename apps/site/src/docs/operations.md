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

- **Model tokens** count uncached input, output and cache writes, the same way for Anthropic, OpenAI and Gemini. OpenAI and Gemini report cached tokens inside their prompt totals, so they're subtracted, and a cached contract doesn't use up a budget.
- **Limits per tenant.** A large customer's plan can allow more than the defaults. Set `{{env}}TENANT_LIMITS` to JSON keyed by tenant id (or `app/tenant`), such as `{"bigco": {"tenantPerMinute": 1000, "tenantTokensPerDay": 50000000}}`. In code, pass `memoryLimiter` or `kvLimiter` a function from the token's claims to that tenant's limits. A misspelled key fails at startup.

## Large contracts

The model gets a reference to your contract with every request, scoped to the user's role, so it never hears of tables that role can't read. Up to 48,000 characters (about 13k tokens), the reference is sent whole and cached per role. A larger contract, such as hundreds of tables, is focused per request. Tables the user's words point at are described field by field: their names, labels, fields, and the metrics and glossary terms that name them. Tables those reference, or are referenced by, come too, and so does everything the view being revised reads. The rest are named in one line. Change the threshold with the `referenceBudget` option.

## Many customer names

Values you share (`values: "share"`) go with each request: at most 200 per field, the names the user's words mention first. Filters on names still match against every value in your app, so a customer outside those 200 is found all the same.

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
npx {{cli}}-conductor
```

| Variable                                                | What it does                                                           |
| ------------------------------------------------------- | ---------------------------------------------------------------------- |
| `{{env}}APPS`                                           | A JSON array of `{ app, secretKey, allowedOrigins }`, for several apps |
| `{{env}}APP`, `{{secretKey}}`, `{{env}}ALLOWED_ORIGINS` | The same for one app. Origins are comma-separated                      |
| `{{env}}PREVIOUS_SECRET_KEYS`                           | Comma-separated keys still accepted while you rotate the secret key    |
| `{{env}}PUSH_KEY`                                       | When set, the only key that can push a contract                        |
| `ANTHROPIC_API_KEY`                                     | The conductor's own model provider key                                 |
| `{{env}}MODEL`                                          | Overrides the default model                                            |
| `{{env}}DATA_DIR`                                       | Where pushed contracts and `usage.jsonl` live                          |
| `{{env}}PROPOSALS_DIR`                                  | Keeps open proposals in owner-only files, so they survive a restart    |
| `{{env}}REDIS_REST_URL`, `{{env}}REDIS_REST_TOKEN`      | A Redis over REST that several instances share (see below)             |
| `PORT`                                                  | The port to listen on                                                  |

`GET /health` answers with `{ ok: true, model }`.

### Several instances

On serverless functions, or behind a load balancer, give every instance the same Redis over REST. Contracts, open proposals and rate counts then live there, so a push reaches every instance and a user's limit holds wherever their request lands. Upstash's `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`, and Vercel's `KV_REST_API_URL` and `KV_REST_API_TOKEN`, work as they are. For another store, pass `kvRegistry`, `kvProposals` and `kvLimiter` your own `KeyValue`: `get`, `set` with an expiry, `delete` and an atomic `incr`.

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
