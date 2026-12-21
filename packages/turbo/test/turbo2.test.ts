import { describe, expect, it } from "vitest";
import { defineBisque, toManifest, z, type Feature } from "@bisquejs/contract";
import { memoryExecutor } from "@bisquejs/ir";
import {
  contractHost,
  loadTurbo,
  parseDelimited,
  sanitizeTree,
  TurboInstance,
  type ContractHostOptions,
  type SafeChild,
  type SafeElement,
  type TurboDraw,
  type TurboFailure,
  type TurboPlanStep,
} from "../src";

const contract = defineBisque({
  app: "shop",
  resources: { products: { fields: { id: z.string(), name: z.string(), price: z.number() }, cap: 100 } },
  intents: {
    "product.reprice": { args: z.object({ id: z.string(), price: z.number().positive() }), policy: "toast-undo" },
    "product.flag": { args: z.object({ id: z.string() }), policy: "toast-undo" },
  },
  context: { productId: { type: z.string(), pages: ["/"], when: "a product is open" }, region: { type: z.string(), pages: ["/"], when: "always" } },
  slots: { "home.main": { accepts: ["spec"] } },
});
const manifest = toManifest(contract);
const noExports = toManifest(defineBisque({ ...contract, exports: { csv: false, print: false } }));
const executor = memoryExecutor(() => ({ products: [{ id: "p1", name: "Apple", price: 2 }] }));

type Run = {
  inst: TurboInstance;
  draws: TurboDraw[];
  errors: TurboFailure[];
  saved: Record<string, unknown>[];
  emitted: [string, unknown][];
  plans: TurboPlanStep[][];
  exported: [string, unknown][];
};

async function run(
  source: string,
  o: { preview?: boolean; store?: Record<string, unknown>; visible?: boolean; host?: Partial<ContractHostOptions>; m?: typeof manifest; off?: Feature[] } = {},
): Promise<Run> {
  const mod = await loadTurbo();
  const r: Run = { inst: null as unknown as TurboInstance, draws: [], errors: [], saved: [], emitted: [], plans: [], exported: [] };
  r.inst = new TurboInstance(mod, {
    host: contractHost({
      manifest: o.m ?? manifest,
      role: "member",
      reads: ["products"],
      acts: ["product.reprice", "product.flag"],
      executor,
      preview: o.preview ?? false,
      act: async () => ({ ok: true }),
      navigate: () => true,
      provides: { context: ["productId"], files: true, exports: ["download", "copy", "print"] },
      store: (m) => r.saved.push(m),
      emit: (k, v) => {
        r.emitted.push([k, v]);
        return true;
      },
      actAll: async (plan) => {
        r.plans.push(plan);
        return { ok: true, message: "all done" };
      },
      pickFile: async () => ({ name: "lots.csv", size: 20, ...parseDelimited("sku,qty\nA1,4\n") }),
      exportData: (kind, payload) => {
        r.exported.push([kind, payload]);
        return true;
      },
      open: () => true,
      ...o.host,
    }),
    env: { context: {}, locale: "en", today: "2026-12-21", preview: o.preview ?? false, theme: {}, store: o.store, visible: o.visible },
    onDraw: (d) => r.draws.push(d),
    onError: (f) => r.errors.push(f),
    off: o.off,
  });
  r.inst.start(source);
  await settle();
  return r;
}

const settle = (ms = 20) => new Promise((res) => setTimeout(res, ms));
const text = (tree: SafeChild[]): string => tree.map((c) => (typeof c === "string" ? c : text(c.children))).join("");
const shown = (r: Run) => text(r.draws.at(-1)?.tree ?? []);
function handlerOf(tree: SafeChild[], ev: "click"): number | undefined {
  for (const c of tree) {
    if (typeof c === "string") continue;
    if (c.on?.[ev] !== undefined) return c.on[ev];
    const h = handlerOf(c.children, ev);
    if (h !== undefined) return h;
  }
}
/** Clicks the first clickable thing, as a real (trusted) click or a scripted one. */
async function click(r: Run, trusted = true) {
  r.inst.dispatch(handlerOf(r.draws.at(-1)!.tree, "click")!, "click", {}, trusted);
  await settle();
}

describe("bisque.store: the artifact's own memory", () => {
  it("remembers values for this user, comes back with them, and holds JSON only", async () => {
    const src = `bisque.app({ view: () => h("button", { onClick: () => bisque.store.set("seen", (bisque.store.get("seen", 0)) + 1) }, "seen ", bisque.store.get("seen", 0), " keys ", bisque.store.keys().join(",")) });`;
    const a = await run(src);
    expect(shown(a)).toBe("seen 0 keys ");
    await click(a, false); // memory is not a write to the app: no gesture needed
    expect(a.saved.at(-1)).toEqual({ seen: 1 });
    const b = await run(src, { store: a.saved.at(-1) });
    expect(shown(b)).toBe("seen 1 keys seen");
    const fns = await run(`bisque.store.set("f", { a: 1, f: () => 1, d: undefined }); bisque.app({ view: () => h("p", null, JSON.stringify(bisque.store.get("f"))) });`);
    expect(shown(fns)).toBe('{"a":1}');
  });

  it("refuses more than 64 KB, keeping what it had, and keeps a preview's memory to itself", async () => {
    const big = await run(`
      bisque.store.set("a", 1);
      let r = "ok"; try { bisque.store.set("b", "x".repeat(70000)); } catch (e) { r = e.name; }
      bisque.app({ view: () => h("p", null, r, " ", bisque.store.keys().join(",")) });
    `);
    expect(shown(big)).toBe("RangeError a");
    const preview = await run(`bisque.store.set("a", 1); bisque.app({ view: () => h("p", null, String(bisque.store.get("a"))) });`, { preview: true });
    expect(shown(preview)).toBe("1");
    expect(preview.saved).toEqual([]);
  });
});

describe("timers", () => {
  it("ticks while visible, waits while hidden, and refuses short intervals and too many timers", async () => {
    const r = await run(`
      bisque.app({ state: { n: 0, short: "", many: "" }, view: (s) => h("p", null, s.n, s.short, s.many) });
      bisque.every(0.5, (s) => bisque.set({ n: s.n + 1 }));
      try { bisque.every(0.1, () => {}); } catch (e) { bisque.set({ short: " short:" + e.name }); }
      try { for (let i = 0; i < 12; i++) bisque.after(60, () => {}); } catch (e) { bisque.set({ many: " many:" + e.name }); }
    `);
    expect(shown(r)).toBe("0 short:RangeError many:RangeError");
    await settle(1150);
    expect(shown(r).startsWith("2")).toBe(true);
    r.inst.setEnv({ context: {}, locale: "en", today: "2026-12-21", preview: false, theme: {}, visible: false });
    const before = shown(r);
    await settle(1100);
    expect(shown(r)).toBe(before);
    r.inst.dispose();
  });
});

describe("hooks, layouts and commands: changing the host's own screens", () => {
  const addon = `
    bisque.app({
      hooks: {
        "table.month.columns": { label: { en: "Margin" }, value: (row) => row.value - row.cost },
        "table.month.rowRules": (row) => (row.value - row.cost < 0 ? "bad" : null),
      },
      layout: { "month.page": (s) => ({ order: ["chart", "table"], hidden: ["brands"] }) },
      commands: { flag: { label: "Flag the first product", keys: "Alt+Shift+F", run: () => bisque.act("product.flag", { id: "p1" }).then((r) => bisque.store.set("last", r.ok)) } },
    });
  `;

  it("computes values per row, and reports what the code provides", async () => {
    const r = await run(addon);
    expect(r.errors).toEqual([]);
    expect(r.inst.meta()).toEqual({
      view: false,
      hooks: { "table.month.columns": { label: { en: "Margin" } }, "table.month.rowRules": {} },
      layouts: ["month.page"],
      commands: [{ id: "flag", label: "Flag the first product", keys: "Alt+Shift+F" }],
    });
    const rows = [
      { value: 10, cost: 4 },
      { value: 3, cost: 5 },
    ];
    expect(r.inst.hook("table.month.columns", rows)).toEqual([6, -2]);
    expect(r.inst.hook("table.month.rowRules", rows)).toEqual([null, "bad"]);
    expect(r.inst.hook("nope", rows)).toBeNull();
    expect(r.inst.layout("month.page")).toEqual({ order: ["chart", "table"], hidden: ["brands"] });
  });

  it("runs a command as a gesture only when the user chose it", async () => {
    const r = await run(addon);
    r.inst.runCommand("flag", false);
    await settle();
    expect(r.saved.at(-1)).toEqual({ last: false });
    r.inst.runCommand("flag", true);
    await settle();
    expect(r.saved.at(-1)).toEqual({ last: true });
  });

  it("a failing or endless hook gives no values, and stops only itself", async () => {
    const bad = await run(`bisque.app({ hooks: { x: (row) => row.missing.deep } });`);
    expect(bad.inst.hook("x", [{}])).toBeNull();
    expect(bad.errors[0]).toMatchObject({ phase: "hook", name: "TypeError" });
    const endless = await run(`bisque.app({ hooks: { x: () => { for (;;) {} } } });`);
    expect(endless.inst.hook("x", [{}])).toBeNull();
    expect(endless.errors[0]).toMatchObject({ name: "Timeout", fatal: true });
  });
});

describe("emit, files, exports, dialogs and plans: all need the user's click", () => {
  const tool = (call: string) => `bisque.app({ state: { r: "" }, view: (s) => h("button", { onClick: async () => bisque.set({ r: String(await (${call})) }) }, s.r) });`;

  it("sets only declared page context, and only after a real click", async () => {
    const r = await run(tool(`bisque.emit("productId", "p1")`));
    await click(r, false);
    expect(shown(r)).toBe("false");
    await click(r, true);
    expect(shown(r)).toBe("true");
    expect(r.emitted).toEqual([["productId", "p1"]]);
    const other = await run(tool(`bisque.emit("region", "north")`));
    await click(other);
    expect(shown(other)).toBe("false");
    const preview = await run(tool(`bisque.emit("productId", "p1")`), { preview: true });
    await click(preview);
    expect(shown(preview)).toBe("false");
  });

  it("reads a file the user chose, parsed, and refuses without a click or a declaration", async () => {
    const r = await run(tool(`bisque.pickFile({ accept: "csv" }).then((f) => f.rows.map((x) => x.sku + "=" + x.qty).join()).catch((e) => e.name)`));
    await click(r, false);
    expect(shown(r)).toBe("Refused");
    await click(r, true);
    expect(shown(r)).toBe("A1=4");
    const undeclared = await run(tool(`bisque.pickFile().catch((e) => e.name)`), { host: { provides: {} } });
    await click(undeclared);
    expect(shown(undeclared)).toBe("Refused");
  });

  it("downloads, copies and prints only on a click, as declared and as the contract allows", async () => {
    const r = await run(tool(`bisque.download("top", [{ a: 1 }]) && bisque.copy("hi") && bisque.print()`));
    await click(r, false);
    expect(shown(r)).toBe("false");
    await click(r, true);
    expect(shown(r)).toBe("true");
    expect(r.exported.map(([k]) => k)).toEqual(["download", "copy", "print"]);
    expect(r.exported[0][1]).toEqual({ name: "top", rows: [{ a: 1 }], text: undefined });
    const off = await run(tool(`bisque.download("top", [{ a: 1 }])`), { m: noExports });
    await click(off);
    expect(shown(off)).toBe("false");
  });

  it("runs a plan of several intents as one write under one confirm", async () => {
    const plan = `bisque.actAll([{ intent: "product.reprice", args: { id: "p1", price: 3 } }, { intent: "product.flag", args: [{ id: "p1" }, { id: "p2" }] }]).then((x) => x.message)`;
    const r = await run(tool(plan));
    await click(r, false);
    expect(shown(r)).toContain("only when the user clicks");
    await click(r, true);
    expect(shown(r)).toBe("all done");
    expect(r.plans[0]).toEqual([
      { intent: "product.reprice", calls: [{ id: "p1", price: 3 }] },
      { intent: "product.flag", calls: [{ id: "p1" }, { id: "p2" }] },
    ]);
    const undeclared = await run(tool(`bisque.actAll([{ intent: "product.delete", args: {} }]).then((x) => x.message)`));
    await click(undeclared);
    expect(shown(undeclared)).toContain("not in this artifact's declared changes");
    const preview = await run(tool(plan), { preview: true });
    await click(preview);
    expect(shown(preview)).toBe("preview");
  });

  it("opens its view in a host dialog only on a click and never in a preview", async () => {
    const r = await run(tool(`bisque.open()`));
    await click(r, false);
    expect(shown(r)).toBe("false");
    await click(r, true);
    expect(shown(r)).toBe("true");
    const preview = await run(tool(`bisque.open()`), { preview: true });
    await click(preview);
    expect(shown(preview)).toBe("false");
  });
});

describe("drawing: canvas commands and icons", () => {
  const first = (tree: SafeChild[]) => tree[0] as SafeElement;

  it("keeps drawing commands and drops anything that could read pixels, load images or name a URL", () => {
    const s = sanitizeTree([
      {
        t: "canvas",
        p: {
          width: 300,
          height: 99999,
          paint: [
            ["fillStyle", "#b00"],
            ["fillRect", 0, 0, 10, 10],
            ["fillText", "hi", 2, 2],
            ["drawImage", "x", 0, 0],
            ["getImageData", 0, 0, 1, 1],
            ["fillStyle", "url(https://evil.example/a.png)"],
            ["font", "12px sans-serif"],
            ["arc", 5, 5, 3, 0, 6.28, true],
            ["lineTo", "1", 2],
          ],
        },
      },
    ]);
    const c = first(s.root);
    expect(c.attrs).toEqual({ width: "300" });
    expect(c.paint).toEqual([
      ["fillStyle", "#b00"],
      ["fillRect", 0, 0, 10, 10],
      ["fillText", "hi", 2, 2],
      ["font", "12px sans-serif"],
      ["arc", 5, 5, 3, 0, 6.28, true],
    ]);
    expect(s.dropped).toBe(5);
  });

  it("draws icons from the built-in set and the host's own, and refuses icon data that is not a path", () => {
    const s = sanitizeTree(
      [
        { t: "icon", p: { name: "truck", size: 20, title: "Delivery" } },
        { t: "icon", p: { name: "brand" } },
        { t: "icon", p: { name: "evil" } },
      ],
      { icons: { brand: "M1 1h10v10H1z", evil: "<script>alert(1)</script>" } },
    );
    expect(s.root).toHaveLength(2);
    const truck = first(s.root);
    expect(truck).toMatchObject({ tag: "svg", attrs: { viewBox: "0 0 24 24", width: "20", role: "img" } });
    expect(text(truck.children)).toBe("Delivery");
    expect((s.root[1] as SafeElement).children[0]).toMatchObject({ tag: "path", attrs: { d: "M1 1h10v10H1z" } });
  });

  it("parses CSV with quotes, a byte-order mark and numbers", () => {
    expect(parseDelimited('\ufeffname,qty,note\n"Pear, green",4,"say ""hi"""\r\nApple,2.5,\n')).toEqual({
      columns: ["name", "qty", "note"],
      rows: [
        { name: "Pear, green", qty: 4, note: 'say "hi"' },
        { name: "Apple", qty: 2.5, note: "" },
      ],
    });
    expect(parseDelimited("a\tb\n1\tx\n").rows).toEqual([{ a: 1, b: "x" }]);
  });
});

describe("automation scripts", () => {
  it("runs run(rows, ctx) with nothing else in reach, inside the limits", async () => {
    const { runScript } = await import("../src");
    const out = await runScript(
      "function run(rows, ctx) { return { rows: rows.filter(r => r.n > 1), memory: { seen: (ctx.memory ? ctx.memory.seen : 0) + 1, today: ctx.today } }; }",
      {
        rows: [{ n: 1 }, { n: 2 }],
        today: "2026-11-09",
        memory: { seen: 4 },
      },
    );
    expect(out).toEqual({ rows: [{ n: 2 }], memory: { seen: 5, today: "2026-11-09" } });
    expect((await runScript("function run(rows) { return rows; }", { rows: [{ a: 1 }], today: "x" })).rows).toEqual([{ a: 1 }]);
    const reach = await runScript("function run() { return [{ f: typeof fetch, s: typeof setTimeout, q: typeof bisque, h: typeof __host_query, i: typeof __input }]; }", {
      rows: [],
      today: "x",
    });
    expect(reach.rows).toEqual([{ f: "undefined", s: "undefined", q: "undefined", h: "undefined", i: "string" }]);
    await expect(runScript("function run() { for (;;) {} }", { rows: [], today: "x" }, { timeoutMs: 50 })).rejects.toThrow(/interrupted|ScriptError|Error/);
    await expect(runScript("var x = 1;", { rows: [], today: "x" })).rejects.toThrow("the script must define function run(rows, ctx)");
    await expect(runScript("function run() { return Promise.resolve([]); }", { rows: [], today: "x" })).rejects.toThrow("not a promise");
  });
});

describe("features the app turned off", () => {
  it("are refused at run time, whatever the code says", async () => {
    const r = await run(
      `
      const tried = [];
      try { bisque.store.set("a", 1); } catch (e) { tried.push(e.message); }
      try { bisque.every(60, () => {}); } catch (e) { tried.push(e.message); }
      bisque.app({ view: () => h("div", null, h("p", null, tried.join(" | ")), h("icon", { name: "star" }), h("canvas", { width: 10, height: 10 })) });
    `,
      { off: ["memory", "timers", "icons", "canvas"] },
    );
    expect(shown(r)).toBe("memory is turned off in this app | timers are turned off in this app");
    expect(r.saved).toEqual([]);
    expect(r.draws.at(-1)!.dropped).toBeGreaterThanOrEqual(2);
    const emit = await run(`bisque.app({ view: () => h("p", null, String(bisque.emit("productId", "p1"))) });`, { off: ["context"] });
    expect(emit.emitted).toEqual([]);
  });
});
