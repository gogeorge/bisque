import { shouldInterruptAfterDeadline } from "quickjs-emscripten-core";
import { loadTurbo } from "./runtime";

/** What an automation's script gets: the rows its query found, the date, and what it kept last run. */
export type ScriptInput = { rows: Record<string, unknown>[]; today: string; memory?: unknown };
/** What it returns: the rows to report (some of those it was given), and what to keep for next run. */
export type ScriptOutput = { rows: unknown[]; memory?: unknown };

export type ScriptOptions = { timeoutMs?: number; memoryBytes?: number };

const MAX_OUT_JSON = 4_000_000;

/**
 * Runs an automation's script on the host's server (`runAutomation`'s
 * `script` option). The script defines `run(rows, { today, memory })` and
 * returns rows, or `{ rows, memory }`. It runs in its own interpreter with
 * no host functions at all: no queries, no intents, no network, no clock
 * but `today`. It sees only the rows the automation's query already
 * returned for the owner, and the runner keeps only known columns of what
 * it returns. Synchronous; one second; 32 MB.
 */
export async function runScript(source: string, input: ScriptInput, opts: ScriptOptions = {}): Promise<ScriptOutput> {
  const mod = await loadTurbo();
  const rt = mod.newRuntime();
  rt.setMemoryLimit(opts.memoryBytes ?? 32 * 1024 * 1024);
  rt.setMaxStackSize(512 * 1024);
  rt.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + (opts.timeoutMs ?? 1000)));
  const vm = rt.newContext();
  try {
    const json = vm.newString(JSON.stringify(input));
    vm.setProp(vm.global, "__input", json);
    json.dispose();
    const fail = (handle: Parameters<typeof vm.dump>[0]): never => {
      const e = vm.dump(handle) as { name?: string; message?: string } | string;
      handle.dispose();
      const err = new Error((typeof e === "string" ? e : `${e?.name ?? "Error"}: ${e?.message ?? "the script failed"}`).slice(0, 300));
      err.name = "ScriptError";
      throw err;
    };
    const loaded = vm.evalCode(`"use strict";\n${source}`, "automation.js", { type: "global" });
    if (loaded.error) fail(loaded.error);
    else loaded.value.dispose();
    const call = vm.evalCode(
      `(function () {
        if (typeof run !== "function") throw new TypeError("the script must define function run(rows, ctx)");
        var input = JSON.parse(__input);
        var out = run(input.rows, Object.freeze({ today: input.today, memory: input.memory === undefined ? null : input.memory }));
        if (out && typeof out.then === "function") throw new TypeError("run must return rows, not a promise");
        return JSON.stringify(Array.isArray(out) ? { rows: out } : out && typeof out === "object" ? out : { rows: [] });
      })()`,
      "run.js",
    );
    if (call.error) return fail(call.error);
    const text = vm.getString(call.value);
    call.value.dispose();
    if (text.length > MAX_OUT_JSON) throw new Error("the script returned too much");
    const out = JSON.parse(text) as { rows?: unknown; memory?: unknown };
    return { rows: Array.isArray(out.rows) ? out.rows : [], ...("memory" in out ? { memory: out.memory } : {}) };
  } finally {
    vm.dispose();
    rt.dispose();
  }
}
