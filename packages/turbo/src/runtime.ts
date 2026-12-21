import {
  newQuickJSWASMModuleFromVariant,
  shouldInterruptAfterDeadline,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSRuntime,
  type QuickJSWASMModule,
} from "quickjs-emscripten-core";
import type { Feature } from "@bisquejs/contract";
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
  /** Several declared intents in one plan, under one host confirm that lists every change. */
  actAll?(plan: TurboPlanStep[]): Promise<{ ok: boolean; message?: string }>;
  /** Saves the artifact's memory (`bisque.store`) for this user: the whole snapshot, at most 64 KB of JSON. */
  store?(memory: Record<string, unknown>): void;
  /** Sets a declared page-context key, so the views around this one follow (`bisque.emit`). */
  emit?(key: string, value: unknown): boolean;
  /** Lets the user choose a file; its contents stay in this browser. Resolves null when they cancel. */
  pickFile?(accept: string): Promise<TurboFile | null>;
  /** Downloads rows as CSV or text, copies text, or prints what the artifact drew, as the contract's export rules allow. */
  exportData?(kind: TurboExportKind, payload: { name?: string; rows?: Record<string, unknown>[]; text?: string }): boolean;
  /** Opens this artifact's view in a host-drawn dialog. */
  open?(): boolean;
};

export type TurboPlanStep = { intent: string; calls: Record<string, unknown>[] };
export type TurboExportKind = "download" | "copy" | "print";
/** A file the user chose: CSV and TSV come parsed into rows, JSON parsed, anything else as text. */
export type TurboFile = { name: string; size: number; text?: string; rows?: Record<string, unknown>[]; columns?: string[]; json?: unknown };
/** What an artifact declared when it started: a view, host hooks (with column labels), layouts, commands. */
export type TurboMeta = {
  view: boolean;
  hooks: Record<string, { label?: string | Record<string, string> }>;
  layouts: string[];
  commands: { id: string; label: string | Record<string, string>; keys?: string }[];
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
  /** The artifact's memory for this user, as last saved (`bisque.store`). */
  store?: Record<string, unknown>;
  /** False while the artifact is off screen or the tab is hidden: timers wait. */
  visible?: boolean;
};

export type TurboPhase = "compile" | "load" | "view" | "event" | "hook";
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
  /** The host's own icons for `h("icon", { name })`, as 24×24 path data. */
  icons?: Record<string, string>;
  /** Features that are off in this app (`resolveFeatures` in @bisquejs/contract): their calls are refused, whatever the source spells. */
  off?: readonly Feature[];
};

/** Timers: the shortest interval, and how many an artifact may hold. */
export const MIN_TIMER_MS = 500;
export const MAX_TIMERS = 10;
/** Rows one hook call may take. */
export const MAX_HOOK_ROWS = 5_000;
export const MAX_MEMORY = 65_536;

const KNOWN_ERRORS = new Set(["SyntaxError", "TypeError", "ReferenceError", "RangeError", "Error"]);
/** Events that count as the user asking for something: only these open a window for writes and navigation. */
const GESTURES = new Set<TurboEventName>(["click", "dblclick", "submit", "change", "keydown"]);
const MAX_DRAW_JSON = 4_000_000;

let modulePromise: Promise<QuickJSWASMModule> | null = null;

/** Loads the interpreter once per page. The WebAssembly is embedded, so nothing is fetched. */
export function loadTurbo(): Promise<QuickJSWASMModule> {
  modulePromise ??= import("@jitl/quickjs-singlefile-mjs-release-sync").then((v) => newQuickJSWASMModuleFromVariant(v.default));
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
  private api: Record<"start" | "dispatch" | "setEnv" | "reload" | "tick" | "hook" | "layout" | "command" | "meta" | "obj", QuickJSHandle> | null = null;
  private timers = new Map<number, ReturnType<typeof setTimeout>>();
  private visible = true;
  private filePending = false;
  private disposed = false;
  private pumping = false;
  private queriesThisTurn = 0;
  private gesture = { until: 0, acts: 0 };
  readonly stats: TurboStats = { refused: [], rows: 0, nodes: 0, draws: 0 };
  private readonly o: Required<Omit<TurboOptions, "host" | "env" | "onDraw" | "onError" | "icons" | "off">> & Pick<TurboOptions, "host" | "onDraw" | "onError" | "icons" | "off">;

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
    this.visible = opts.env.visible !== false;
    this.install(opts.env);
  }

  /** True within a short window after a real click, submit, change or Enter/Space. */
  private isOff(f: Feature): boolean {
    return !!this.o.off?.includes(f);
  }

  private inGesture() {
    return this.o.now() <= this.gesture.until;
  }

  /** A deferred the code awaits, settled with a string later (never synchronously: the handle must reach the code first). */
  private deferred() {
    const d = this.vm.newPromise();
    const settle = (ok: boolean, payload: string) => {
      if (this.disposed) return;
      const h = ok ? this.vm.newString(payload) : this.vm.newError({ name: "Refused", message: payload });
      if (ok) d.resolve(h);
      else d.reject(h);
      h.dispose();
      d.dispose();
      this.pump();
    };
    return { handle: d.handle, later: (ok: boolean, payload: string) => void Promise.resolve().then(() => settle(ok, payload)), settle };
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

    fn("__host_act_all", (planH) => {
      const d = this.deferred();
      const done = (r: { ok: boolean; message?: string }) => d.settle(true, JSON.stringify({ ok: r.ok, message: r.message ?? (r.ok ? "done" : "refused") }));
      let plan: unknown;
      try {
        plan = JSON.parse(vm.getString(planH));
      } catch {
        plan = null;
      }
      const valid =
        Array.isArray(plan) &&
        plan.length > 0 &&
        plan.length <= 4 &&
        plan.every((s) => s && typeof s.intent === "string" && Array.isArray(s.calls) && s.calls.every((c: unknown) => c && typeof c === "object" && !Array.isArray(c)));
      // One plan is one write: it takes one of the gesture's acts, and needs the gesture like any write.
      if (this.isOff("plans")) d.later(true, JSON.stringify({ ok: false, message: "several changes at once are turned off in this app" }));
      else if (!this.inGesture() || this.gesture.acts <= 0) d.later(true, JSON.stringify({ ok: false, message: "changes run only when the user clicks or submits something" }));
      else if (!valid) d.later(true, JSON.stringify({ ok: false, message: "actAll takes one to four { intent, args } steps" }));
      else if (!this.o.host.actAll) d.later(true, JSON.stringify({ ok: false, message: "this app runs one change at a time" }));
      else {
        this.gesture.acts--;
        this.o.host.actAll(plan as TurboPlanStep[]).then(done, (e) => done({ ok: false, message: e instanceof Error ? e.message : String(e) }));
      }
      return d.handle;
    });

    fn("__host_store", (jsonH) => {
      if (this.isOff("memory")) return vm.newString("off");
      const json = vm.getString(jsonH);
      if (json.length > MAX_MEMORY) return vm.newString("0");
      try {
        const m = JSON.parse(json);
        if (m && typeof m === "object" && !Array.isArray(m)) this.o.host.store?.(m);
      } catch {
        return vm.newString("0");
      }
      return vm.newString("1");
    });

    fn("__host_timer", (idH, msH, repeatH) => {
      const id = vm.getNumber(idH);
      const ms = vm.getNumber(msH);
      const repeat = vm.getNumber(repeatH);
      if (repeat === -1) {
        const t = this.timers.get(id);
        if (t !== undefined) {
          clearTimeout(t);
          clearInterval(t);
        }
        this.timers.delete(id);
        return vm.newString("1");
      }
      if (this.isOff("timers")) return vm.newString("off");
      if (!Number.isFinite(ms) || ms < MIN_TIMER_MS || ms > 86_400_000 || this.timers.size >= MAX_TIMERS) return vm.newString("0");
      const fire = () => {
        if (repeat !== 1) this.timers.delete(id);
        // Off screen or in a hidden tab, a tick is skipped rather than queued.
        if (this.disposed || !this.visible || !this.api) return;
        this.turn();
        const h = vm.newNumber(id);
        this.call(this.api.tick, "event", h);
        h.dispose();
      };
      this.timers.set(id, repeat === 1 ? setInterval(fire, ms) : setTimeout(fire, ms));
      return vm.newString("1");
    });

    fn("__host_emit", (keyH, valueH) => {
      const key = vm.getString(keyH);
      let value: unknown;
      try {
        value = JSON.parse(vm.getString(valueH));
      } catch {
        return vm.newString("0");
      }
      return vm.newString(!this.isOff("context") && this.inGesture() && this.o.host.emit?.(key, value) ? "1" : "0");
    });

    fn("__host_file", (acceptH) => {
      const accept = vm.getString(acceptH);
      const d = this.deferred();
      // Choosing a file is the user's act: only after a gesture, one at a time.
      if (this.isOff("files")) d.later(false, "reading files is turned off in this app");
      else if (!this.inGesture() || !this.o.host.pickFile || this.filePending) d.later(false, "a file can be chosen only when the user clicks something");
      else {
        this.filePending = true;
        this.o.host.pickFile(accept).then(
          (f) => {
            this.filePending = false;
            d.settle(true, f ? JSON.stringify(f) : "");
          },
          (e) => {
            this.filePending = false;
            d.settle(false, e instanceof Error ? e.message : String(e));
          },
        );
      }
      return d.handle;
    });

    fn("__host_export", (kindH, payloadH) => {
      const kind = vm.getString(kindH) as TurboExportKind;
      let payload: { name?: unknown; body?: { rows?: unknown; text?: unknown }; text?: unknown } = {};
      try {
        payload = JSON.parse(vm.getString(payloadH)) ?? {};
      } catch {
        return vm.newString("0");
      }
      if (this.isOff("exports") || !this.inGesture() || !this.o.host.exportData || !["download", "copy", "print"].includes(kind)) return vm.newString("0");
      const rows = Array.isArray(payload.body?.rows) ? (payload.body.rows as unknown[]).filter((r) => r && typeof r === "object" && !Array.isArray(r)) : undefined;
      const text = typeof payload.body?.text === "string" ? payload.body.text : typeof payload.text === "string" ? payload.text : undefined;
      const ok = this.o.host.exportData(kind, {
        name: typeof payload.name === "string" ? payload.name.slice(0, 80) : undefined,
        rows: rows as Record<string, unknown>[] | undefined,
        text: text?.slice(0, 5_000_000),
      });
      return vm.newString(ok ? "1" : "0");
    });

    fn("__host_open", () => vm.newString(!this.isOff("dialogs") && this.inGesture() && this.o.host.open?.() ? "1" : "0"));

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
      const s = sanitizeTree(JSON.parse(json), { icons: this.o.icons, noCanvas: this.isOff("canvas"), noIcons: this.isOff("icons") });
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
      this.fail({ phase: (["compile", "load", "view", "event", "hook"] as const).includes(phase) ? phase : "view", name: known, line: line > 0 ? line : undefined, message });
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
      tick: vm.getProp(obj, "tick"),
      hook: vm.getProp(obj, "hook"),
      layout: vm.getProp(obj, "layout"),
      command: vm.getProp(obj, "command"),
      meta: vm.getProp(obj, "meta"),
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
    this.visible = env.visible !== false;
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

  /**
   * Values for a host hook (an extension point): the code's function for
   * that point, run once per row of the screen it decorates. Synchronous and
   * bounded like any entry. Returns null when the code has no such hook or
   * it failed; the host checks every value against the point's type.
   */
  hook(point: string, rows: unknown[]): unknown[] | null {
    if (this.disposed || !this.api || rows.length > MAX_HOOK_ROWS || this.isOff("hooks")) return null;
    const out = this.callString(this.api.hook, "hook", point, JSON.stringify(rows));
    try {
      const v = out === null ? null : JSON.parse(out);
      return Array.isArray(v) && v.length === rows.length ? v : null;
    } catch {
      return null;
    }
  }

  /** The code's arrangement for a host layout: data the host checks against the layout's sections. */
  layout(id: string): unknown {
    if (this.disposed || !this.api || this.isOff("layouts")) return null;
    const out = this.callString(this.api.layout, "hook", id);
    try {
      return out === null ? null : JSON.parse(out);
    } catch {
      return null;
    }
  }

  /** What the code declared it provides. */
  meta(): TurboMeta | null {
    if (this.disposed || !this.api) return null;
    const out = this.callString(this.api.meta, "hook");
    try {
      if (out === null) return null;
      const m = JSON.parse(out) as TurboMeta;
      return {
        view: m.view,
        hooks: this.isOff("hooks") ? {} : m.hooks,
        layouts: this.isOff("layouts") ? [] : m.layouts,
        commands: this.isOff("commands") ? [] : m.commands,
      };
    } catch {
      return null;
    }
  }

  /** Runs one of the code's commands. A command the user chose in the host's palette, or by its shortcut, is a gesture. */
  runCommand(id: string, trusted: boolean): void {
    if (this.disposed || !this.api || this.isOff("commands")) return;
    if (trusted) this.gesture = { until: this.o.now() + this.o.gestureMs, acts: this.o.actsPerGesture };
    this.turn();
    const h = this.vm.newString(id);
    this.call(this.api.command, "event", h);
    h.dispose();
  }

  private turn() {
    this.queriesThisTurn = 0;
  }

  /** Calls into the prelude with string arguments and takes a string back. */
  private callString(f: QuickJSHandle, phase: TurboPhase, ...args: string[]): string | null {
    this.turn();
    this.deadline();
    const hs = args.map((a) => this.vm.newString(a));
    const r = this.vm.callFunction(f, this.vm.undefined, ...hs);
    for (const h of hs) h.dispose();
    if (r.error) {
      this.vmError(phase, r.error);
      return null;
    }
    const s = this.vm.typeof(r.value) === "string" ? this.vm.getString(r.value) : null;
    r.value.dispose();
    this.pump();
    return s;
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
    for (const t of this.timers.values()) {
      clearTimeout(t);
      clearInterval(t);
    }
    this.timers.clear();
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
