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
  `fetch`, `WebSocket`, `RTCPeerConnection`, DOM, `setTimeout` or `localStorage`: those objects do not exist in
  the interpreter. Timers (`bisque.every`) and memory (`bisque.store`) are host functions with their own limits. (A sandboxed iframe was ruled out because no major browser enforces a CSP that blocks WebRTC.)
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

## More than one box

Hooks, layouts, context keys, files and exports are refused unless the draft declared them in `manifest.provides`. Plans use the draft's declared `acts`.

- `bisque.store`: up to 64 KB of JSON per artifact and user, saved by the host and restored with `env.store`.
- `bisque.every`, `bisque.after` and `bisque.clear`: at least 0.5 s, at most 10 timers, paused while `env.visible` is false.
- Entry points the host pulls:
  - `instance.hook(point, rows)`: values per row, for the host's extension points; check them with `checkHookValue`;
  - `instance.layout(id)`: an arrangement; check it with `checkLayout`;
  - `instance.meta()`: the hooks, layouts and commands the code declared;
  - `instance.runCommand(id, trusted)`: a trusted command opens a gesture window.
- Calls that need a gesture:
  - `bisque.emit(key, value)` for declared context keys;
  - `bisque.pickFile({ accept })`: `chooseFile`/`readTurboFile` parse CSV, TSV and JSON in the browser;
  - `bisque.download`, `bisque.copy`, `bisque.print`, under the contract's `exports`;
  - `bisque.open()`;
  - `bisque.actAll(steps)`: one confirm for up to 4 intents.
- `h("canvas", { paint })` with allowlisted 2D calls, and `h("icon", { name })` with built-in icons or the host's (`icons` option).
- `runScript(source, { rows, today, memory })` runs an automation's `run(rows, ctx)` on the server, in a fresh interpreter with no host functions. Pass it to `runAutomation`'s `script` option.

Pass `off: ["memory", "canvas", …]` (features from `@bisquejs/contract`) to refuse what the app has turned off: the
calls throw or return nothing, `canvas` and `icon` elements are dropped, and `hook`, `layout`, `meta` and `runCommand`
leave out what is off. `@bisquejs/react` passes the app's `featuresOff`.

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
