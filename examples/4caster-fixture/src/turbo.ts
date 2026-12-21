import type { CodeDraft } from "@bisquejs/spec";

/**
 * Reference Bisque Turbo artifact for the 4caster fixture: what the model
 * writes when the user turns Turbo on. Nothing in the catalog draws this
 * (a searchable, switchable bar race with a detail pane and a note form),
 * yet it reads and writes only what a spec could: sales and products, and
 * `note.add` after a click, through the host's runner.
 */
export const leaderboardSource = `// Product leaderboard for the month on screen, as an SVG bar chart.
const T = {
  en: { title: "Product leaderboard", search: "Filter products", value: "RON", pieces: "pieces", none: "No sales this month.", open: "Open product", note: "Note", add: "Add note", added: "Note added", share: "of the month" },
  ro: { title: "Clasament produse", search: "Filtrează produse", value: "RON", pieces: "bucăți", none: "Nicio vânzare luna aceasta.", open: "Deschide produsul", note: "Notă", add: "Adaugă notă", added: "Notă adăugată", share: "din lună" },
};
const tr = (k) => (T[bisque.locale] || T.en)[k];

bisque.app({
  state: { rows: null, q: "", by: "value", picked: null, note: "", status: "" },

  async load() {
    const rows = await bisque.query({
      scan: "sales",
      join: [{ on: "product_id", to: "products" }],
      where: [["month", "=", bisque.context.month]],
      groupBy: ["products.id", "products.name"],
      measures: [{ sum: "value_ron", as: "value" }, { sum: "qty_pieces", as: "pieces" }],
      orderBy: [["value", "desc"]],
      limit: 200,
    });
    return { rows };
  },

  view(s) {
    if (!s.rows) return h("p", { class: "muted" }, "…");
    if (!s.rows.length) return h("p", { class: "muted" }, tr("none"));
    const total = s.rows.reduce((a, r) => a + (r[s.by] || 0), 0);
    const shown = s.rows
      .filter((r) => r["products.name"].toLowerCase().includes(s.q.toLowerCase()))
      .sort((a, b) => b[s.by] - a[s.by])
      .slice(0, 8);
    const max = Math.max(1, ...shown.map((r) => r[s.by]));
    const W = 560, row = 30;
    const fmt = (n) => (s.by === "value" ? bisque.fmt.money(n) : bisque.fmt.number(n, 0));
    const picked = s.rows.find((r) => r["products.id"] === s.picked);

    return h("div", { class: "board" },
      h("div", { class: "bar" },
        h("input", { type: "search", placeholder: tr("search"), value: s.q, "aria-label": tr("search"), onInput: (e) => bisque.set({ q: e.value }) }),
        h("div", { class: "seg", role: "group" },
          ["value", "pieces"].map((k) => h("button", { type: "button", class: s.by === k ? "on" : "", "aria-pressed": s.by === k, onClick: () => bisque.set({ by: k }) }, tr(k)))),
      ),
      h("svg", { viewBox: "0 0 " + W + " " + (shown.length * row + 4), role: "img", "aria-label": tr("title") },
        h("defs", null, h("linearGradient", { id: "g", x1: 0, x2: 1 }, h("stop", { offset: "0%", style: { stopColor: "var(--bq-accent, #2f6fdb)" } }), h("stop", { offset: "100%", style: { stopColor: "var(--bq-accent, #2f6fdb)", stopOpacity: 0.55 } }))),
        shown.map((r, i) => {
          const w = Math.max(2, (r[s.by] / max) * (W - 230));
          const on = r["products.id"] === s.picked;
          return h("g", { class: on ? "row on" : "row", transform: "translate(0," + i * row + ")", onClick: () => bisque.set({ picked: on ? null : r["products.id"], status: "" }) },
            h("text", { x: 0, y: 19, class: "name" }, r["products.name"].length > 22 ? r["products.name"].slice(0, 21) + "…" : r["products.name"]),
            h("rect", { x: 160, y: 5, width: w, height: 20, rx: 4, fill: "url(#g)" }),
            h("text", { x: 166 + w, y: 19, class: "num" }, fmt(r[s.by])));
        })),
      picked && h("div", { class: "detail" },
        h("b", null, picked["products.name"]),
        h("span", { class: "muted" }, " · " + bisque.fmt.percent(total ? picked[s.by] / total : 0) + " " + tr("share")),
        h("div", { class: "actions" },
          h("button", { type: "button", onClick: () => bisque.navigate("open.product", { productId: picked["products.id"] }) }, tr("open")),
          h("form", { onSubmit: async () => {
              if (!s.note.trim()) return;
              const r = await bisque.act("note.add", { productId: picked["products.id"], body: s.note.trim(), kind: "general" });
              bisque.set({ status: r.ok ? tr("added") : r.message, note: r.ok ? "" : s.note });
            } },
            h("input", { type: "text", placeholder: tr("note"), value: s.note, maxlength: 500, "aria-label": tr("note"), onInput: (e) => bisque.set({ note: e.value }) }),
            h("button", { type: "submit" }, tr("add")))),
        s.status && h("p", { class: "muted", role: "status" }, s.status)),
    );
  },

  css: ".board{display:grid;gap:10px}.bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}" +
    ".bar input{flex:1;min-width:140px;padding:4px 8px;border:1px solid var(--bq-border);border-radius:6px}" +
    ".seg{display:inline-flex;border:1px solid var(--bq-border);border-radius:6px;overflow:hidden}.seg button{border:0;background:none;padding:4px 10px;cursor:pointer}" +
    ".seg button.on{background:var(--bq-accent,#2f6fdb);color:#fff}svg{width:100%;height:auto}.row{cursor:pointer}.row:hover rect,.row.on rect{opacity:.8}" +
    ".row.on .name{font-weight:600}.name,.num{font-size:12px;fill:currentColor}.num{fill:var(--bq-muted)}" +
    ".detail{display:grid;gap:6px;padding:10px;border:1px solid var(--bq-border);border-radius:8px;animation:in .15s ease-out}" +
    ".actions,.actions form{display:flex;gap:6px;flex-wrap:wrap}.actions input{padding:4px 8px;border:1px solid var(--bq-border);border-radius:6px}" +
    ".actions button{padding:4px 10px;border:1px solid var(--bq-border);border-radius:6px;background:none;cursor:pointer}.muted{color:var(--bq-muted)}" +
    "@keyframes in{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}",
});
`;

export function leaderboardDraft(slot = "month.below-table"): CodeDraft {
  return {
    kind: "code",
    title: { en: "Product leaderboard", ro: "Clasament produse" },
    source: leaderboardSource,
    manifest: { reads: ["sales", "products"], acts: ["note.add"] },
    placement: slot === "nav.primary" ? { slot, label: { en: "Leaderboard", ro: "Clasament" } } : { slot },
  };
}

/**
 * Reference Bisque Turbo add-on: code that changes the host's own month
 * screen instead of drawing in a slot. It adds a "RON per piece" column and
 * row colours to the host's month table (extension points), can put the
 * added views above the table (a layout), remembers the user's warning line
 * (memory), and offers commands with shortcuts. The host draws every value
 * with its own cells, after checking it against the contract.
 */
export const monthAddonSource = `// Month table helper: a RON-per-piece column, row colours, and a remembered warning line.
const L = {
  en: { col: "RON / piece", up: "Raise the warning line", down: "Lower the warning line", swap: "Swap the table and the added views" },
  ro: { col: "RON / bucată", up: "Ridică pragul de avertizare", down: "Coboară pragul de avertizare", swap: "Schimbă tabelul cu vizualizările adăugate" },
};
const tr = (k) => (L[bisque.locale] || L.en)[k];
// The user's own settings, kept with this add-on between visits.
const line = () => bisque.store.get("line") || 5;
const first = () => !!bisque.store.get("first");

bisque.app({
  state: {},
  hooks: {
    "table.month.columns": { label: tr("col"), value: (r) => (r.pieces ? Math.round((r.value / r.pieces) * 100) / 100 : null) },
    "table.month.rowRules": { value: (r) => (!r.pieces ? null : r.value / r.pieces < line() ? "warn" : r.value / r.pieces > line() * 3 ? "ok" : null) },
  },
  layout: { "page.month": () => (first() ? { order: ["added", "table"] } : { order: ["table", "added"] }) },
  commands: {
    up: { label: tr("up"), keys: "alt+shift+u", run: () => { bisque.store.set("line", line() + 1); bisque.set({}); } },
    down: { label: tr("down"), keys: "alt+shift+d", run: () => { bisque.store.set("line", Math.max(1, line() - 1)); bisque.set({}); } },
    order: { label: tr("swap"), keys: "mod+shift+l", run: () => { bisque.store.set("first", !first()); bisque.set({}); } },
  },
});
`;

export function monthAddonDraft(): CodeDraft {
  return {
    kind: "code",
    title: { en: "Month table helper", ro: "Ajutor pentru tabelul lunii" },
    source: monthAddonSource,
    manifest: { reads: [], acts: [], provides: { hooks: ["table.month.columns", "table.month.rowRules"], layouts: ["page.month"] } },
    placement: { slot: "@addon", label: { en: "Month table helper", ro: "Ajutor tabel lună" } },
  };
}
