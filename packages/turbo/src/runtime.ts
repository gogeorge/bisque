import {
  newQuickJSWASMModuleFromVariant,
  shouldInterruptAfterDeadline,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSRuntime,
  type QuickJSWASMModule,
} from "quickjs-emscripten-core";
import { PRELUDE } from "./prelude";
import { sanitizeStylesheet, sanitizeTree, type SafeChild, type TurboEventName } from "./sanitize";

/**
 * What the code may ask of the host. Each call is checked by whoever
 * implements it (see `contractHost`): the runtime only adds the limits that
 * belong to running code (gestures for writes, queries per turn).
 */
export type TurboHost = {
  /** Runs a query after checking it against the contract, the role and the artifact's reads. Rejects with a `TurboRefusal` otherwise. */
  query(ir: unknown): Promise<unknown[]>;
  /** Runs a declared intent through the host's own runner (args, role, batch, rate, confirm). */
  act(intent: string, calls: Record<string, unknown>[]): Promise<{ ok: boolean; message?: string }>;
  /** Opens a host page through a declared navigation. */
  navigate(name: string, args: Record<string, unknown>): boolean;
};

/** A refused call, with the problem codes that say why (codes only cross to diagnostics, never messages). */
export class TurboRefusal extends Error {
  constructor(
    message: string,
    readonly codes: string[] = [],
  ) {
    super(message);
    this.name = "TurboRefusal";
  }
}

export type TurboEnv = {
  /** The slot's page context, as the host gives it to specs. */
  context: Record<string, unknown>;
  locale: string;
  today: string;
  /** True in the composer's preview: writes and navigation do nothing. */
  preview: boolean;
  /** Current theme token values: host settings, not records. */
  theme: Record<string, string>;
};

export type TurboPhase = "compile" | "load" | "view" | "event";
export type TurboFailure = {
  phase: TurboPhase;
  /** Error class: SyntaxError, TypeError, …, or Timeout, OutOfMemory, TooLarge, Refused, NoView. */
  name: string;
  /** Line in the artifact's source, when the error came from it. */
  line?: number;
  /** For the user and the developer, in this browser only; never sent to the conductor unless the phase is compile. */
  message: string;
  /** True when the instance had to stop (timeout, memory): it draws nothing more. */
  fatal: boolean;
};

export type TurboDraw = { tree: SafeChild[]; css: string; nodes: number; dropped: number; cssRefused?: string };

export type TurboOptions = {
  host: TurboHost;
  env: TurboEnv;
  onDraw: (d: TurboDraw) => void;
  onError: (f: TurboFailure) => void;
  /** Milliseconds of computation one entry into the interpreter may take. */
  timeoutMs?: number;
  memoryBytes?: number;
  /** Queries per load or per event. */
  maxQueries?: number;
  /** Writes allowed per user gesture, and how long a gesture lasts. */
  actsPerGesture?: number;
  gestureMs?: number;
  now?: () => number;
};

const KNOWN_ERRORS = new Set(["SyntaxError", "TypeError", "ReferenceError", "RangeError", "Error"]);
/** Events that count as the user asking for something: only these open a window for writes and navigation. */
const GESTURES = new Set<TurboEventName>(["click", "dblclick", "submit", "change", "keydown"]);
const MAX_DRAW_JSON = 4_000_000;

let modulePromise: Promise<QuickJSWASMModule> | null = null;

/**
 * Loads the interpreter once per page. The WebAssembly is embedded, so nothing is fetched. This is QuickJS's browser build: the
 * general one also imports Node's `module`, which Next.js refuses to bundle for a page. It runs in Node as well.
 */
export function loadTurbo(): Promise<QuickJSWASMModule> {
  modulePromise ??= import("@jitl/quickjs-singlefile-browser-release-sync").then((v) => newQuickJSWASMModuleFromVariant(v.default));
  return modulePromise;
}

/** Diagnostics for the preview: what went wrong first, and how much was read and drawn. Shape only. */
export type TurboStats = { error?: Omit<TurboFailure, "fatal">; refused: string[]; rows: number; nodes: number; draws: number };

/**
 * One running code artifact. Each has its own interpreter runtime: its own
 * heap, memory limit and interrupt deadline, and no globals but the
 * prelude's. Nothing in it can reach the network, the DOM, timers, storage
 * or the host's JavaScript; it can only call the three host functions, and
 * the host decides each call.
 */
export class TurboInstance {
  private rt: QuickJSRuntime;
  private vm: QuickJSContext;
  private api: { start: QuickJSHandle; dispatch: QuickJSHandle; setEnv: QuickJSHandle; reload: QuickJSHandle; obj: QuickJSHandle } | null = null;
  private disposed = false;
  private pumping = false;
  private queriesThisTurn = 0;
  private gesture = { until: 0, acts: 0 };
  readonly stats: TurboStats = { refused: [], rows: 0, nodes: 0, draws: 0 };
  private readonly o: Required<Omit<TurboOptions, "host" | "env" | "onDraw" | "onError">> & Pick<TurboOptions, "host" | "onDraw" | "onError">;

  constructor(mod: QuickJSWASMModule, opts: TurboOptions) {
    this.o = {
      timeoutMs: 1000,
      memoryBytes: 32 * 1024 * 1024,
      maxQueries: 20,
      actsPerGesture: 4,
      gestureMs: 10_000,
      now: Date.now,
      // An option given as undefined keeps its default.
      ...(Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined)) as TurboOptions),
    };
    this.rt = mod.newRuntime();
    this.rt.setMemoryLimit(this.o.memoryBytes);
    this.rt.setMaxStackSize(1024 * 1024);
    this.vm = this.rt.newContext();
    this.install(opts.env);
  }

  private deadline() {
    this.rt.setInterruptHandler(shouldInterruptAfterDeadline(this.o.now() + this.o.timeoutMs));
  }

  private fail(f: Omit<TurboFailure, "fatal">, fatal = false) {
    if (!this.stats.error) this.stats.error = { phase: f.phase, name: f.name, line: f.line, message: f.message };
    this.o.onError({ ...f, fatal });
    if (fatal) this.dispose();
  }

  /** Classifies an error coming out of the interpreter; interrupts and memory exhaustion stop the instance. */
  private vmError(phase: TurboPhase, h: QuickJSHandle) {
    const e = this.vm.dump(h) as { name?: string; message?: string; stack?: string; lineNumber?: number } | string;
    h.dispose();
    const name = typeof e === "object" && e ? String(e.name ?? "Error") : "Error";
    const message = typeof e === "object" && e ? String(e.message ?? "") : String(e);
    if (/interrupted/i.test(message) || name === "InternalError") {
      const oom = /out of memory|memory/i.test(message);
      return this.fail(
        { phase, name: oom ? "OutOfMemory" : /stack/i.test(message) ? "RangeError" : "Timeout", message: oom ? "The code used too much memory." : "The code ran for too long." },
        true,
      );
    }
    const line = typeof e === "object" && e ? (e.lineNumber ?? Number(/turbo\.js:(\d+)/.exec(String(e.stack ?? ""))?.[1] ?? 0)) : 0;
    this.fail({ phase, name: KNOWN_ERRORS.has(name) ? name : "Error", line: line || undefined, message });
  }

  private install(env: TurboEnv) {
    const vm = this.vm;
    const fn = (name: string, f: (...args: QuickJSHandle[]) => QuickJSHandle | undefined) => {
      const h = vm.newFunction(name, f);
      vm.setProp(vm.global, name, h);
      h.dispose();
    };

    fn("__host_query", (irH) => {
      const text = vm.getString(irH);
      const d = vm.newPromise();
      const settle = (ok: boolean, payload: string, codes: string[] = []) => {
        // A stopped instance's handles are already freed with its context.
        if (this.disposed) return;
        if (ok) {
          const s = vm.newString(payload);
          d.resolve(s);
          s.dispose();
        } else {
          for (const c of codes) if (!this.stats.refused.includes(c)) this.stats.refused.push(c);
          const e = vm.newError({ name: "Refused", message: payload });
          d.reject(e);
          e.dispose();
        }
        d.dispose();
        this.pump();
      };
      // Settled later even when refused now: the promise handle must reach the code before it is resolved and freed.
      if (++this.queriesThisTurn > this.o.maxQueries) void Promise.resolve().then(() => settle(false, `at most ${this.o.maxQueries} queries at a time`, ["limit"]));
      else {
        let ir: unknown;
        try {
          ir = JSON.parse(text);
        } catch {
          ir = null;
        }
        this.o.host.query(ir).then(
          (rows) => {
            this.stats.rows += rows.length;
            settle(true, JSON.stringify(rows));
          },
          (err) => settle(false, err instanceof Error ? err.message : String(err), err instanceof TurboRefusal ? err.codes : ["schema"]),
        );
      }
      return d.handle;
    });

    fn("__host_act", (intentH, callsH) => {
      const intent = vm.getString(intentH);
      const text = vm.getString(callsH);
      const d = vm.newPromise();
      const settle = (r: { ok: boolean; message?: string }) => {
        if (this.disposed) return;
        const s = vm.newString(JSON.stringify({ ok: r.ok, message: r.message ?? (r.ok ? "done" : "refused") }));
        d.resolve(s);
        s.dispose();
        d.dispose();
        this.pump();
      };
      // Writes need a person: only within a short window after a click, submit, change or key press, and only a few per gesture.
      const refuse = (message: string) => void Promise.resolve().then(() => settle({ ok: false, message }));
      if (this.o.now() > this.gesture.until || this.gesture.acts <= 0) refuse("changes run only when the user clicks or submits something");
      else {
        this.gesture.acts--;
        let calls: unknown;
        try {
          calls = JSON.parse(text);
        } catch {
          calls = null;
        }
        if (!Array.isArray(calls) || !calls.every((c) => c && typeof c === "object" && !Array.isArray(c))) refuse("act takes an object or a list of objects");
        else this.o.host.act(intent, calls as Record<string, unknown>[]).then(settle, (e) => settle({ ok: false, message: e instanceof Error ? e.message : String(e) }));
      }
      return d.handle;
    });

    fn("__host_navigate", (nameH, argsH) => {
      const name = vm.getString(nameH);
      let args: unknown;
      try {
        args = JSON.parse(vm.getString(argsH));
      } catch {
        args = null;
      }
      const ok = this.o.now() <= this.gesture.until && !!args && typeof args === "object" && !Array.isArray(args) && this.o.host.navigate(name, args as Record<string, unknown>);
      return vm.newString(ok ? "1" : "0");
    });

    fn("__host_render", (treeH, cssH) => {
      const json = vm.getString(treeH);
      const css = vm.getString(cssH);
      if (json.length > MAX_DRAW_JSON) {
        this.fail({ phase: "view", name: "TooLarge", message: "The view is too large to draw." });
        return undefined;
      }
      const s = sanitizeTree(JSON.parse(json));
      const sheet = sanitizeStylesheet(css);
      this.stats.nodes = s.nodes;
      this.stats.draws++;
      if (sheet.refused) this.fail({ phase: "view", name: "Refused", message: `The stylesheet was left out: ${sheet.refused}.` });
      this.o.onDraw({ tree: s.root, css: sheet.css, nodes: s.nodes, dropped: s.dropped, cssRefused: sheet.refused });
      return undefined;
    });

    fn("__host_error", (phaseH, nameH, lineH, messageH) => {
      const phase = vm.getString(phaseH) as TurboPhase;
      const name = vm.getString(nameH);
      const line = vm.getNumber(lineH);
      const message = vm.getString(messageH);
      const known = name === "NoView" || name === "Refused" ? name : KNOWN_ERRORS.has(name) ? name : "Error";
      this.fail({ phase: (["compile", "load", "view", "event"] as const).includes(phase) ? phase : "view", name: known, line: line > 0 ? line : undefined, message });
      return undefined;
    });

    const envH = vm.newString(JSON.stringify(env));
    vm.setProp(vm.global, "__env", envH);
    envH.dispose();

    this.deadline();
    const r = vm.evalCode(PRELUDE, "bisque-prelude.js");
    if (r.error) {
      // The prelude is ours; failing here is a bug, not the artifact's fault.
      const e = vm.dump(r.error);
      r.error.dispose();
      throw new Error(`turbo prelude failed: ${JSON.stringify(e)}`);
    }
    r.value.dispose();
    // Keep the control functions on the host side and take them off the global, so the artifact cannot replace them.
    const obj = vm.getProp(vm.global, "__bisque");
    this.api = {
      obj,
      start: vm.getProp(obj, "start"),
      dispatch: vm.getProp(obj, "dispatch"),
      setEnv: vm.getProp(obj, "setEnv"),
      reload: vm.getProp(obj, "reload"),
    };
    const undef = vm.undefined;
    vm.setProp(vm.global, "__bisque", undef);
  }

  /** Compiles and starts the artifact: draws its initial state, then runs its load. */
  start(source: string): void {
    if (this.disposed || !this.api) return;
    this.deadline();
    const r = this.vm.evalCode(source, "turbo.js");
    if (r.error) {
      this.vmError("compile", r.error);
      return;
    }
    r.value.dispose();
    this.turn();
    this.call(this.api.start, "view");
  }

  /** A DOM event on something the artifact drew. `trusted` is the browser's `isTrusted`: only real user events open a window for writes. */
  dispatch(handler: number, event: TurboEventName, payload: { value?: string; checked?: boolean; key?: string }, trusted: boolean): void {
    if (this.disposed || !this.api) return;
    if (trusted && GESTURES.has(event)) this.gesture = { until: this.o.now() + this.o.gestureMs, acts: this.o.actsPerGesture };
    this.turn();
    const id = this.vm.newNumber(handler);
    const p = this.vm.newString(JSON.stringify(payload));
    this.call(this.api.dispatch, "event", id, p);
    id.dispose();
    p.dispose();
  }

  /** New page context, locale, theme or preview state. Context changes reload. */
  setEnv(env: TurboEnv): void {
    if (this.disposed || !this.api) return;
    this.turn();
    const s = this.vm.newString(JSON.stringify(env));
    this.call(this.api.setEnv, "load", s);
    s.dispose();
  }

  /** The host's data changed: run load again. */
  reload(): void {
    if (this.disposed || !this.api) return;
    this.turn();
    this.call(this.api.reload, "load");
  }

  private turn() {
    this.queriesThisTurn = 0;
  }

  private call(f: QuickJSHandle, phase: TurboPhase, ...args: QuickJSHandle[]) {
    this.deadline();
    const r = this.vm.callFunction(f, this.vm.undefined, ...args);
    if (r.error) {
      this.vmError(phase, r.error);
      return;
    }
    r.value.dispose();
    this.pump();
  }

  /** Runs pending promise jobs (resolved queries, scheduled draws) under the deadline. */
  private pump() {
    if (this.disposed || this.pumping) return;
    this.pumping = true;
    try {
      for (let i = 0; i < 1000 && !this.disposed; i++) {
        this.deadline();
        const r = this.rt.executePendingJobs();
        if (r.error) {
          this.vmError("event", r.error);
          continue;
        }
        if (r.value === 0) break;
      }
    } finally {
      this.pumping = false;
    }
  }

  get stopped(): boolean {
    return this.disposed;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    try {
      if (this.api) for (const h of Object.values(this.api)) h.dispose();
      this.vm.dispose();
      this.rt.dispose();
    } catch {
      // A runtime stopped mid-job can refuse to free cleanly; it is unreachable either way.
    }
  }
}

/** Starts a code artifact. */
export async function runTurbo(source: string, opts: TurboOptions): Promise<TurboInstance> {
  const mod = await loadTurbo();
  const t = new TurboInstance(mod, opts);
  t.start(source);
  return t;
}
