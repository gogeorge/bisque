/**
 * JavaScript evaluated in the interpreter before the artifact's own code:
 * the `h` and `bisque` globals the model writes against (TURBO_GUIDE in
 * `@bisquejs/spec`). It is convenience, not a boundary. The artifact's code
 * can overwrite anything here; every call it makes still lands in the host
 * functions (`__host_*`), which the runtime checks, and everything it draws
 * is sanitized on the host side.
 */
export const PRELUDE = String.raw`
(function () {
  "use strict";
  var hostQuery = globalThis.__host_query, hostAct = globalThis.__host_act, hostNavigate = globalThis.__host_navigate;
  var hostRender = globalThis.__host_render, hostError = globalThis.__host_error;
  delete globalThis.__host_query; delete globalThis.__host_act; delete globalThis.__host_navigate;
  delete globalThis.__host_render; delete globalThis.__host_error;

  var env = JSON.parse(globalThis.__env); delete globalThis.__env;
  var app = null, state = {}, handlers = [], dirty = false, loadSeq = 0, started = false;
  var MAX_NODES = 5000, MAX_DEPTH = 64;

  function h(tag, props) {
    var children = [];
    for (var i = 2; i < arguments.length; i++) children.push(arguments[i]);
    return { $bq: 1, tag: tag, props: props || {}, children: children };
  }
  function Fragment(props) { return (props && props.children) || []; }

  function lineOf(e) {
    var m = /turbo\.js:(\d+)/.exec(String((e && e.stack) || ""));
    return m ? Number(m[1]) : 0;
  }
  function report(phase, e) {
    var name = e && typeof e === "object" && typeof e.name === "string" ? e.name : "Error";
    var message = e && typeof e === "object" && typeof e.message === "string" ? e.message : String(e);
    hostError(phase, name, lineOf(e), message);
  }

  function serialize(x, budget, depth, out) {
    if (x === null || x === undefined || x === false || x === true) return;
    if (Array.isArray(x)) { for (var i = 0; i < x.length; i++) serialize(x[i], budget, depth, out); return; }
    if (typeof x === "string") { budget.n++; out.push(x); return; }
    if (typeof x === "number") { budget.n++; out.push(String(x)); return; }
    if (typeof x === "object" && x.$bq === 1) {
      if (++budget.n > MAX_NODES) throw new RangeError("a view may draw at most " + MAX_NODES + " nodes");
      if (depth > MAX_DEPTH) throw new RangeError("a view may nest at most " + MAX_DEPTH + " deep");
      if (typeof x.tag === "function") { serialize(x.tag(Object.assign({}, x.props, { children: x.children })), budget, depth, out); return; }
      var p = {}, on = {}, keys = Object.keys(x.props);
      for (var k = 0; k < keys.length; k++) {
        var key = keys[k], v = x.props[key];
        if (typeof v === "function") {
          if (/^on[A-Z]/.test(key)) { handlers.push(v); on[key.slice(2).toLowerCase()] = handlers.length - 1; }
        } else if (key === "style" && v && typeof v === "object") {
          var st = {}, sk = Object.keys(v);
          for (var j = 0; j < sk.length; j++) { var sv = v[sk[j]]; if (typeof sv === "string" || typeof sv === "number") st[sk[j]] = sv; }
          p.style = st;
        } else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") p[key] = v;
      }
      var c = [];
      serialize(x.children, budget, depth + 1, c);
      out.push({ t: String(x.tag), p: p, on: on, c: c });
      return;
    }
    budget.n++; out.push(String(x));
  }

  function render() {
    dirty = false;
    if (!app) return;
    handlers = [];
    var out = [];
    try {
      serialize(app.view(state), { n: 0 }, 0, out);
    } catch (e) { report("view", e); return; }
    var css = app.css === undefined || app.css === null ? "" : typeof app.css === "function" ? app.css(state) : app.css;
    hostRender(JSON.stringify(out), String(css));
  }
  function schedule() {
    if (dirty || !started) return;
    dirty = true;
    Promise.resolve().then(render);
  }
  function merge(patch) {
    if (patch && typeof patch === "object" && !Array.isArray(patch)) state = Object.assign({}, state, patch);
  }
  function load() {
    if (!app || typeof app.load !== "function") return Promise.resolve();
    var seq = ++loadSeq;
    return Promise.resolve()
      .then(function () { return app.load(state); })
      .then(function (r) { if (seq === loadSeq) { merge(r); schedule(); } }, function (e) { if (seq === loadSeq) report("load", e); });
  }

  function pad(n) { return n < 10 ? "0" + n : String(n); }
  function group(s) { return s.replace(/\B(?=(\d{3})+(?!\d))/g, ","); }
  var MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  var fmt = Object.freeze({
    number: function (n, digits) {
      if (typeof n !== "number" || !isFinite(n)) return "–";
      var d = digits === undefined ? (Math.abs(n) >= 100 ? 0 : Math.abs(n) >= 10 ? 1 : 2) : digits;
      var s = Math.abs(n).toFixed(d), parts = s.split(".");
      return (n < 0 ? "−" : "") + group(parts[0]) + (parts[1] && Number(parts[1]) !== 0 ? "." + parts[1] : "");
    },
    money: function (n) { return typeof n === "number" && isFinite(n) ? (n < 0 ? "−" : "") + group(Math.abs(n).toFixed(2)) : "–"; },
    percent: function (r, digits) { return typeof r === "number" && isFinite(r) ? (r * 100).toFixed(digits === undefined ? 1 : digits) + "%" : "–"; },
    date: function (iso) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso)); return m ? Number(m[3]) + " " + MONTHS[Number(m[2]) - 1] + " " + m[1] : String(iso); },
    month: function (iso) { var m = /^(\d{4})-(\d{2})/.exec(String(iso)); return m ? MONTHS[Number(m[2]) - 1] + " " + m[1] : String(iso); },
  });

  var bisque = Object.freeze({
    app: function (def) {
      if (app) throw new Error("bisque.app was called twice");
      if (!def || typeof def.view !== "function") throw new TypeError("bisque.app needs { view(state) { ... } }");
      app = def;
      state = Object.assign({}, def.state || {});
    },
    query: function (ir) { return hostQuery(JSON.stringify(ir)).then(JSON.parse); },
    act: function (intent, args) {
      var calls = Array.isArray(args) ? args : [args === undefined ? {} : args];
      return hostAct(String(intent), JSON.stringify(calls)).then(JSON.parse);
    },
    navigate: function (name, args) { return hostNavigate(String(name), JSON.stringify(args || {})) === "1"; },
    set: function (patch) { merge(typeof patch === "function" ? patch(state) : patch); schedule(); },
    reload: function () { return load(); },
    get state() { return state; },
    get context() { return env.context; },
    get locale() { return env.locale; },
    get today() { return env.today; },
    get preview() { return env.preview; },
    get theme() { return env.theme; },
    fmt: fmt,
    log: function () {},
  });
  Object.defineProperty(globalThis, "h", { value: h, writable: false, configurable: false });
  Object.defineProperty(globalThis, "Fragment", { value: Fragment, writable: false, configurable: false });
  Object.defineProperty(globalThis, "bisque", { value: bisque, writable: false, configurable: false });

  globalThis.__bisque = {
    start: function () {
      if (!app) { hostError("compile", "NoView", 0, "the source never called bisque.app({ view })"); return; }
      started = true;
      render();
      load();
    },
    dispatch: function (id, payload) {
      var f = handlers[id];
      if (typeof f !== "function") return;
      try {
        var r = f(JSON.parse(payload));
        if (r && typeof r.then === "function") r.then(null, function (e) { report("event", e); });
      } catch (e) { report("event", e); }
    },
    setEnv: function (json) {
      var next = JSON.parse(json), changed = JSON.stringify(next.context) !== JSON.stringify(env.context);
      env = next;
      if (changed) load(); else schedule();
    },
    reload: function () { load(); },
  };
})();
`;
