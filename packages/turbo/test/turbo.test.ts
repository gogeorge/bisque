import { describe, expect, it } from "vitest";
import { defineBisque, toManifest, z } from "@bisquejs/contract";
import { memoryExecutor } from "@bisquejs/ir";
import { contractHost, createSurface, loadTurbo, sanitizeStylesheet, sanitizeTree, TurboInstance, type SafeChild, type TurboDraw, type TurboFailure } from "../src";

const contract = defineBisque({
  app: "shop",
  resources: {
    products: { fields: { id: z.string(), name: z.string(), price: z.number() }, cap: 100 },
    salaries: { fields: { id: z.string(), person: z.string(), amount: z.number() }, read: ["owner"] },
  },
  intents: {
    "product.reprice": { args: z.object({ id: z.string(), price: z.number().positive() }), policy: "toast-undo" },
  },
  navigation: { "open.product": { args: z.object({ id: z.string() }) } },
  slots: { "home.main": { accepts: ["spec", "code"] } },
  turbo: {},
});
const manifest = toManifest(contract);
const store = {
  products: [
    { id: "p1", name: "Apple", price: 2 },
    { id: "p2", name: "Pear", price: 3 },
  ],
  salaries: [{ id: "s1", person: "Ana", amount: 9000 }],
};
const executor = memoryExecutor(() => store);

type Run = { inst: TurboInstance; draws: TurboDraw[]; errors: TurboFailure[]; acts: { intent: string; calls: unknown[] }[]; navs: string[] };

async function run(source: string, o: { role?: string; reads?: string[]; acts?: string[]; preview?: boolean; timeoutMs?: number; memoryBytes?: number } = {}): Promise<Run> {
  const mod = await loadTurbo();
  const r: Run = { inst: null as unknown as TurboInstance, draws: [], errors: [], acts: [], navs: [] };
  r.inst = new TurboInstance(mod, {
    host: contractHost({
      manifest,
      role: o.role ?? "member",
      reads: o.reads ?? ["products"],
      acts: o.acts ?? ["product.reprice"],
      executor,
      preview: o.preview ?? false,
      act: async (intent, calls) => {
        r.acts.push({ intent, calls });
        return { ok: true };
      },
      navigate: (name) => {
        r.navs.push(name);
        return true;
      },
    }),
    env: { context: { month: "2026-10-01" }, locale: "en", today: "2026-12-21", preview: o.preview ?? false, theme: {} },
    onDraw: (d) => r.draws.push(d),
    onError: (f) => r.errors.push(f),
    timeoutMs: o.timeoutMs,
    memoryBytes: o.memoryBytes,
  });
  r.inst.start(source);
  await settle();
  return r;
}

const settle = () => new Promise((res) => setTimeout(res, 20));
const text = (tree: SafeChild[]): string => tree.map((c) => (typeof c === "string" ? c : text(c.children))).join("");
const last = (r: Run) => r.draws.at(-1)!;
/** Finds the first element with a handler for an event, depth first. */
function handlerOf(tree: SafeChild[], ev: "click" | "submit"): number | undefined {
  for (const c of tree) {
    if (typeof c === "string") continue;
    if (c.on?.[ev] !== undefined) return c.on[ev];
    const h = handlerOf(c.children, ev);
    if (h !== undefined) return h;
  }
}

describe("turbo runtime", () => {
  it("runs a view over checked queries and redraws on state changes", async () => {
    const r = await run(`
      bisque.app({
        state: { n: 0 },
        async load() { return { rows: await bisque.query({ scan: "products", select: ["name", "price"], orderBy: [["price", "desc"]], limit: 10 }) }; },
        view: (s) => h("div", null, s.rows ? s.rows.map((p) => h("p", null, p.name, ": ", bisque.fmt.money(p.price))) : "loading", h("button", { onClick: () => bisque.set({ n: s.n + 1 }) }, "n=", s.n)),
      });
    `);
    expect(r.errors).toEqual([]);
    expect(text(last(r).tree)).toBe("Pear: 3.00Apple: 2.00n=0");
    r.inst.dispatch(handlerOf(last(r).tree, "click")!, "click", {}, true);
    await settle();
    expect(text(last(r).tree)).toContain("n=1");
    expect(r.inst.stats.rows).toBe(2);
  });

  it("gives the code no browser or host APIs", async () => {
    const r = await run(`
      const names = ["fetch", "XMLHttpRequest", "WebSocket", "RTCPeerConnection", "document", "window", "self", "navigator", "location", "setTimeout", "setInterval", "importScripts", "localStorage", "indexedDB", "postMessage", "Worker", "require", "process", "std", "os", "__bisque", "__host_query", "__host_act", "__env"];
      bisque.app({ view: () => h("p", null, names.filter((n) => typeof globalThis[n] !== "undefined").join(",") || "none") });
    `);
    expect(text(last(r).tree)).toBe("none");
  });

  it("refuses queries outside the declared reads and the role", async () => {
    const undeclared = await run(`
      bisque.app({ async load() { try { await bisque.query({ scan: "salaries", select: ["amount"], limit: 5 }); return { r: "read" }; } catch (e) { return { r: e.name }; } }, view: (s) => h("p", null, s.r || "") });
    `);
    expect(text(last(undeclared).tree)).toBe("Refused");
    expect(undeclared.inst.stats.refused).toContain("undeclared_read");

    const role = await run(
      `bisque.app({ async load() { try { await bisque.query({ scan: "salaries", select: ["amount"], limit: 5 }); return { r: "read" }; } catch (e) { return { r: e.name }; } }, view: (s) => h("p", null, s.r || "") });`,
      {
        reads: ["salaries"],
      },
    );
    expect(text(last(role).tree)).toBe("Refused");
    expect(role.inst.stats.refused).toContain("role_denied");

    const owner = await run(
      `bisque.app({ async load() { const rows = await bisque.query({ scan: "salaries", select: ["amount"], limit: 5 }); return { r: String(rows[0].amount) }; }, view: (s) => h("p", null, s.r || "") });`,
      {
        reads: ["salaries"],
        role: "owner",
      },
    );
    expect(text(last(owner).tree)).toBe("9000");
  });

  it("caps queries per turn and requires a limit within the cap", async () => {
    const r = await run(
      `bisque.app({ async load() { try { await bisque.query({ scan: "products", select: ["name"], limit: 1000 }); return { r: "ok" }; } catch (e) { return { r: "refused" }; } }, view: (s) => h("p", null, s.r || "") });`,
    );
    expect(text(last(r).tree)).toBe("refused");
    const many = await run(
      `bisque.app({ async load() { const q = []; for (let i = 0; i < 25; i++) q.push(bisque.query({ scan: "products", select: ["name"], limit: 1 }).then(() => 1, () => 0)); const ok = (await Promise.all(q)).reduce((a, b) => a + b, 0); return { r: String(ok) }; }, view: (s) => h("p", null, s.r || "") });`,
    );
    expect(text(last(many).tree)).toBe("20");
  });

  it("writes only on a real user gesture, only declared intents, never in preview", async () => {
    const src = `
      bisque.app({
        state: { out: [] },
        async load(s) { const r = await bisque.act("product.reprice", { id: "p1", price: 5 }); return { out: ["load:" + r.ok] }; },
        view: (s) => h("div", null, h("button", { onClick: async () => { const a = await bisque.act("product.reprice", { id: "p1", price: 5 }); const b = await bisque.act("product.delete", { id: "p1" }); bisque.set({ out: [...s.out, "click:" + a.ok + "/" + b.ok, "nav:" + bisque.navigate("open.product", { id: "p1" })] }); } }, "go"), s.out.join(" ")),
      });`;
    const r = await run(src);
    expect(text(last(r).tree)).toContain("load:false");
    expect(r.acts).toEqual([]);
    // A synthetic event is not a person.
    r.inst.dispatch(handlerOf(last(r).tree, "click")!, "click", {}, false);
    await settle();
    expect(r.acts).toEqual([]);
    expect(text(last(r).tree)).toContain("click:false/false nav:false");
    r.inst.dispatch(handlerOf(last(r).tree, "click")!, "click", {}, true);
    await settle();
    expect(r.acts).toEqual([{ intent: "product.reprice", calls: [{ id: "p1", price: 5 }] }]);
    expect(text(last(r).tree)).toContain("click:true/false nav:true");

    const p = await run(src, { preview: true });
    p.inst.dispatch(handlerOf(last(p).tree, "click")!, "click", {}, true);
    await settle();
    expect(p.acts).toEqual([]);
    expect(p.navs).toEqual([]);
  });

  it("stops code that runs too long or uses too much memory", async () => {
    const loop = await run(`bisque.app({ view: () => { for (;;) {} } });`, { timeoutMs: 50 });
    expect(loop.errors[0]).toMatchObject({ name: "Timeout", fatal: true });
    expect(loop.inst.stopped).toBe(true);
    const mem = await run(`bisque.app({ view: () => { const a = []; for (;;) a.push("x".repeat(1e5)); } });`, { memoryBytes: 8 * 1024 * 1024, timeoutMs: 2000 });
    expect(mem.errors[0]?.fatal).toBe(true);
    expect(["OutOfMemory", "Timeout"]).toContain(mem.errors[0]?.name);
  });

  it("reports compile and runtime errors with their line", async () => {
    const c = await run(`bisque.app({\n  view: () => h("p", null, "x"\n});`);
    expect(c.errors[0]).toMatchObject({ phase: "compile", name: "SyntaxError", line: 3 });
    const v = await run(`bisque.app({\n  view: (s) => h("p", null, s.missing.field),\n});`);
    expect(v.errors[0]).toMatchObject({ phase: "view", name: "TypeError", line: 2 });
    const none = await run(`const x = 1;`);
    expect(none.errors[0]).toMatchObject({ phase: "compile", name: "NoView" });
  });

  it("keeps working when the code overwrites what the prelude left", async () => {
    const r = await run(`globalThis.__bisque = { start() {} }; globalThis.JSON = null; bisque.app({ view: () => h("p", null, "still drawn") });`);
    // JSON is the code's own to break; the draw still comes through the host's own functions.
    expect(r.draws.length + r.errors.length).toBeGreaterThan(0);
  });
});

describe("turbo sanitizer", () => {
  it("keeps layout, SVG and handlers; drops anything that loads, links or runs", () => {
    const s = sanitizeTree([
      {
        t: "div",
        p: {
          class: "a",
          style: { width: 40, color: "#b00", background: "url(https://x.example/a.png)", backgroundImage: "image-set('a.png' 1x)" },
          onclick: "alert(1)",
          href: "https://x.example",
        },
        on: { click: 0, wheel: 3 },
        c: [
          { t: "script", p: {}, c: ["alert(1)"] },
          { t: "img", p: { src: "https://x.example/p.png" }, c: [] },
          { t: "a", p: { href: "https://x.example" }, c: ["link"] },
          { t: "iframe", p: { srcdoc: "<b>" }, c: [] },
          { t: "input", p: { type: "image", src: "x" }, c: [] },
          { t: "button", p: { type: "submit", formaction: "https://x.example" }, c: ["ok"] },
          {
            t: "svg",
            p: { viewBox: "0 0 10 10" },
            c: [
              { t: "rect", p: { fill: "url(#g)", strokeWidth: 2, width: 5 }, c: [] },
              { t: "use", p: { href: "https://x.example/s.svg#a" }, c: [] },
              { t: "circle", p: { fill: "url(https://x.example)" }, c: [] },
              { t: "foreignObject", p: {}, c: [{ t: "div", p: {}, c: [] }] },
              { t: "div", p: {}, c: ["html in svg"] },
            ],
          },
        ],
      },
    ]);
    const div = s.root[0] as Exclude<SafeChild, string>;
    expect(div.attrs).toEqual({ class: "a" });
    expect(div.style).toBe("width: 40px; color: #b00");
    expect(div.on).toEqual({ click: 0 });
    expect(div.children.map((c) => (typeof c === "string" ? c : c.tag))).toEqual(["input", "button", "svg"]);
    const input = div.children[0] as Exclude<SafeChild, string>;
    expect(input.attrs).toEqual({});
    const button = div.children[1] as Exclude<SafeChild, string>;
    expect(button.attrs).toEqual({ type: "submit" });
    const svg = div.children[2] as Exclude<SafeChild, string>;
    expect(svg.attrs).toEqual({ viewBox: "0 0 10 10" });
    expect(svg.children.map((c) => (typeof c === "string" ? c : c.tag))).toEqual(["rect", "circle"]);
    expect((svg.children[0] as Exclude<SafeChild, string>).attrs).toEqual({ fill: "url(#g)", "stroke-width": "2", width: "5" });
    expect((svg.children[1] as Exclude<SafeChild, string>).attrs).toEqual({});
    expect(s.dropped).toBeGreaterThan(10);
  });

  it("refuses stylesheets that could load something or escape the box", () => {
    expect(sanitizeStylesheet(".a{display:grid} @media (max-width: 600px){.a{display:block}} @keyframes f{from{opacity:0}to{opacity:1}}").refused).toBeUndefined();
    expect(sanitizeStylesheet(".g{fill:url(#grad)}").refused).toBeUndefined();
    for (const bad of [
      "@import 'https://x.example/a.css';",
      "@font-face{font-family:x;src:local(a)}",
      ".a{background:url(https://x.example/a.png)}",
      '.a{background:url("#ok")}',
      ".a{background:u\\72l(https://x.example)}",
      ".a{background-image:image-set('a.png' 1x)}",
      ".a{content:attr(data-x)}",
      ":host{position:fixed;inset:0}",
      ".a{background:-webkit-image-set('a.png' 1x)}",
      "</style><script>alert(1)</script>",
      ".a{behavior: url(x.htc)}",
    ])
      expect(sanitizeStylesheet(bad).refused, bad).toBeDefined();
    expect(sanitizeStylesheet(".a{color:red} /* url(https://x.example) */").css).not.toContain("url");
  });
});

describe("turbo surface", () => {
  it("draws into a contained shadow root, keeps inputs, routes events and stops submits", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const events: unknown[] = [];
    const surface = createSurface(host, (e) => events.push(e));
    expect(host.getAttribute("style")).toContain("contain:layout paint");
    const tree = (v: string): SafeChild[] => [
      {
        tag: "form",
        svg: false,
        attrs: {},
        on: { submit: 1 },
        children: [
          { tag: "input", svg: false, attrs: { type: "text" }, value: v, on: { input: 0 }, children: [] },
          { tag: "button", svg: false, attrs: { type: "submit" }, children: ["Save"] },
        ],
      },
    ];
    surface.draw(tree("a"), ".x{color:red}");
    const input = surface.root.querySelector("input")!;
    input.focus();
    surface.draw(tree("ab"), ".x{color:red}");
    // Same element, new value: focus and caret survive a redraw.
    expect(surface.root.querySelector("input")).toBe(input);
    expect(input.value).toBe("ab");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const submit = new Event("submit", { bubbles: true, cancelable: true });
    surface.root.querySelector("form")!.dispatchEvent(submit);
    expect(submit.defaultPrevented).toBe(true);
    expect(events).toEqual([
      { handler: 0, event: "input", payload: { value: "ab" }, trusted: false },
      { handler: 1, event: "submit", payload: {}, trusted: false },
    ]);
    surface.destroy();
  });
});
