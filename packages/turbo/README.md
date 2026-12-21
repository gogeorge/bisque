# @bisquejs/turbo

Bisque Turbo: runs code artifacts in an isolated QuickJS interpreter and draws what they return.

Part of [Bisque](https://github.com/gogeorge/bisque): contract-bounded, end-user generative customization for embedded web apps. A host declares a
contract; its users ask for views and tools in plain language; a propose-only conductor returns a declarative spec that
runs on the user's data in the browser. The model never sees a record.

```bash
npm i @bisquejs/turbo
```

Specs cover what the catalog can draw. Turbo is for everything else: when a user types `/turbo` in the composer, the model can write a
small JavaScript program instead (`bisque.app({ state, load, view, css })`), and the user can change almost anything
about how it looks and behaves. The worst a bad program can do is show something wrong inside its own box. It cannot
reach the network, the page, the user's session or any record outside the contract.

`@bisquejs/react` uses this package for you, and there is nothing to turn on: any user, in any app Bisque is integrated
in, types `/turbo` in the composer (`/turbo off` to stop, `/turbo <request>` to turn it on and ask at once). Code
can go in any slot that takes views or pages. An app that cannot allow WebAssembly turns Turbo off with
`turbo: false` in its contract.

Code proposals are checked (`validateCodeDraft` in `@bisquejs/spec`),
described by the host, previewed on local data with writes switched off, and saved only on Apply.

## What keeps it safe

- **No browser in the box.** The code runs in QuickJS compiled to WebAssembly, in the page's own thread. It has no
  `fetch`, `WebSocket`, `RTCPeerConnection`, DOM, timers or storage: those objects do not exist in
  the interpreter. (A sandboxed iframe was ruled out because no major browser enforces a CSP that blocks WebRTC.)
- **Every call is a contract call.** The only way out is the bridge from `contractHost`:
  - `bisque.query(ir)` is checked by the same query validator as a spec, with the artifact's declared reads and the
    user's role, and runs on the host's executor. Rows go into the interpreter, which has no way to send them on.
  - `bisque.act(intent, calls)` goes through the host's intent runner (declared intent, role, schema-checked args,
    rate, host confirm), only within 10 seconds of a real click, submit, change or Enter/Space key, at most four per
    gesture, and never in a preview.
  - `bisque.navigate(name, args)` uses the host's declared navigations, after a gesture, never in a preview.
- **What it draws is data.** The view returns a tree; the host sanitizes it against tag, attribute and CSS allowlists
  (no links, images, frames, scripts, `href`, `src` or `url()` beyond `#fragment`) and patches it into a shadow root
  whose host is `contain: layout paint style` with `overflow: clip`. Handlers are indexes the host maps back into the
  interpreter.
- **Bounded.** 1 s per entry, 32 MB of memory, 20 queries per turn, 5,000 nodes. A program that breaks these stops with
  an error in its own box.

Errors go back to the conductor only as a phase, a kind from a fixed list, a line number and (for syntax errors) the
compiler's message, never values.

## Using it directly

```ts
import { contractHost, createSurface, runTurbo } from "@bisquejs/turbo";

let turbo;
const surface = createSurface(el, (e) => turbo?.dispatch(e.handler, e.event, e.payload, e.trusted));
const host = contractHost({ manifest, role, reads: draft.manifest.reads, acts: draft.manifest.acts, executor, preview: false, act, navigate });
turbo = await runTurbo(draft.source, { host, env, onDraw: surface.draw, onError: console.warn });
```

Pages that send a CSP need `'wasm-unsafe-eval'` in `script-src`: `bisqueCsp({ conductorUrl })` from
`@bisquejs/next/server` adds it.

Every Bisque package shares one version; see the [changelog](https://github.com/gogeorge/bisque/blob/main/CHANGELOG.md). Documentation lives in
the [repository](https://github.com/gogeorge/bisque#readme).

MIT © Crasi
