# @crasi/bisque-cli

bisque init, introspect, review, check, push.

Part of [Bisque](https://github.com/gogeorge/bisque): contract-bounded, end-user generative customization for embedded web apps. A host declares a contract; its users ask for views and tools in plain language; a propose-only conductor returns a declarative spec that runs on the user's data in the browser. The model never sees a record.

```bash
npm i @crasi/bisque-cli
```

```bash
npm i -D @crasi/bisque-cli

npx --no bisque init                     # wire a host up, --agent for a coding agent
npx --no bisque introspect --from supabase
npx --no bisque review --sign "Your Name"
npx --no bisque check                    # the CI gate: contract diff, broken artifacts, unconfirmed intents, signature
```

`check` exits non-zero until the review sheet is signed for the current contract hash, and `push` refuses an unsigned
or stale review. Use `npx --no` (or a local install): the unscoped name `bisque` on npm is an unrelated package.

Every Bisque package shares one version; see the [changelog](https://github.com/gogeorge/bisque/blob/main/CHANGELOG.md). Documentation lives in the
[repository](https://github.com/gogeorge/bisque#readme).

MIT © Crasi
