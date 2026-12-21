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
  var G = globalThis;
  var hostQuery = G.__host_query, hostAct = G.__host_act, hostActAll = G.__host_act_all, hostNavigate = G.__host_navigate;
  var hostRender = G.__host_render, hostError = G.__host_error, hostStore = G.__host_store, hostTimer = G.__host_timer;
  var hostEmit = G.__host_emit, hostFile = G.__host_file, hostExport = G.__host_export, hostOpen = G.__host_open;
  ["__host_query", "__host_act", "__host_act_all", "__host_navigate", "__host_render", "__host_error", "__host_store", "__host_timer",
   "__host_emit", "__host_file", "__host_export", "__host_open"].forEach(function (k) { delete G[k]; });

  var env = JSON.parse(G.__env); delete G.__env;
  var app = null, state = {}, handlers = [], dirty = false, loadSeq = 0, started = false;
  var MAX_NODES = 5000, MAX_DEPTH = 64, MAX_MEMORY = 65536;
  var memory = env.store && typeof env.store === "object" && !Array.isArray(env.store) ? env.store : {};
  var timers = {}, timerSeq = 0;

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
        } else if (key === "paint" && Array.isArray(v)) p.paint = v;
        else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") p[key] = v;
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
      if (typeof app.view === "function") serialize(app.view(state), { n: 0 }, 0, out);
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

  // JSON values only: what goes into memory or out to the host is plain data.
  function plain(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
  function persist() {
    var json = JSON.stringify(memory);
    if (json.length > MAX_MEMORY) throw new RangeError("bisque.store holds at most " + MAX_MEMORY + " characters of JSON");
    if (hostStore(json) === "off") throw new Error("memory is turned off in this app");
  }
  var store = Object.freeze({
    get: function (key, fallback) { var v = memory[String(key)]; return v === undefined ? fallback : plain(v); },
    set: function (key, value) {
      var k = String(key), before = memory[k];
      if (value === undefined) delete memory[k]; else memory[k] = plain(value);
      try { persist(); } catch (e) { if (before === undefined) delete memory[k]; else memory[k] = before; throw e; }
    },
    delete: function (key) { delete memory[String(key)]; persist(); },
    keys: function () { return Object.keys(memory); },
    clear: function () { memory = {}; persist(); },
  });

  function timer(seconds, fn, repeat) {
    if (typeof fn !== "function") throw new TypeError("a timer needs a function");
    var id = ++timerSeq;
    var ok = hostTimer(id, Number(seconds) * 1000, repeat ? 1 : 0);
    if (ok === "off") throw new Error("timers are turned off in this app");
    if (ok !== "1") throw new RangeError("too many timers, or too short an interval (at least 0.5 seconds; at most 10 timers)");
    timers[id] = { fn: fn, repeat: repeat };
    return id;
  }
  function gestureCall(r) { return r === "1"; }
  function hooksOf() { return (app && app.hooks && typeof app.hooks === "object") ? app.hooks : {}; }
  function commandsOf() { return (app && app.commands && typeof app.commands === "object") ? app.commands : {}; }
  function label(x) { return typeof x === "string" ? x : x && typeof x === "object" ? plain(x) : undefined; }

  var bisque = Object.freeze({
    app: function (def) {
      if (app) throw new Error("bisque.app was called twice");
      if (!def || (typeof def.view !== "function" && !def.hooks && !def.commands && !def.layout))
        throw new TypeError("bisque.app needs { view(state) { ... } }, or hooks, commands or a layout");
      app = def;
      state = Object.assign({}, def.state || {});
    },
    actAll: function (steps) {
      if (!Array.isArray(steps)) throw new TypeError("actAll takes a list of { intent, args }");
      var plan = steps.map(function (s) { return { intent: String(s && s.intent), calls: Array.isArray(s && s.args) ? s.args : [s && s.args !== undefined ? s.args : {}] }; });
      return hostActAll(JSON.stringify(plan)).then(JSON.parse);
    },
    store: store,
    every: function (seconds, fn) { return timer(seconds, fn, true); },
    after: function (seconds, fn) { return timer(seconds, fn, false); },
    clear: function (id) { if (timers[id]) { delete timers[id]; hostTimer(Number(id), 0, -1); } },
    emit: function (key, value) { return gestureCall(hostEmit(String(key), JSON.stringify(value === undefined ? null : value))); },
    pickFile: function (opts) {
      var accept = opts && opts.accept ? String(opts.accept) : "csv";
      return hostFile(accept).then(function (s) { return s === "" ? null : JSON.parse(s); });
    },
    download: function (name, data) {
      var body = typeof data === "string" ? { text: data } : { rows: Array.isArray(data) ? plain(data) : [] };
      return gestureCall(hostExport("download", JSON.stringify({ name: String(name || "export"), body: body })));
    },
    copy: function (text) { return gestureCall(hostExport("copy", JSON.stringify({ text: String(text) }))); },
    print: function () { return gestureCall(hostExport("print", "{}")); },
    open: function () { return gestureCall(hostOpen()); },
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
    get visible() { return env.visible !== false; },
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
    tick: function (id) {
      var t = timers[id];
      if (!t) return;
      if (!t.repeat) delete timers[id];
      try {
        var r = t.fn(state);
        if (r && typeof r.then === "function") r.then(null, function (e) { report("event", e); });
      } catch (e) { report("event", e); }
    },
    // Host hooks: one call per batch of rows, synchronous, values only.
    hook: function (point, rowsJson) {
      var h = hooksOf()[point];
      var f = typeof h === "function" ? h : h && typeof h.value === "function" ? h.value : null;
      if (!f) return "null";
      var rows = JSON.parse(rowsJson), out = new Array(rows.length);
      try {
        for (var i = 0; i < rows.length; i++) { var v = f(rows[i], i, state); out[i] = v === undefined ? null : v; }
      } catch (e) { report("hook", e); return "null"; }
      return JSON.stringify(out);
    },
    layout: function (id) {
      var l = app && app.layout && app.layout[id];
      if (!l) return "null";
      try { return JSON.stringify(typeof l === "function" ? l(state) : l); } catch (e) { report("hook", e); return "null"; }
    },
    command: function (id) {
      var c = commandsOf()[id];
      var f = typeof c === "function" ? c : c && typeof c.run === "function" ? c.run : null;
      if (!f) return;
      try {
        var r = f(state);
        if (r && typeof r.then === "function") r.then(null, function (e) { report("event", e); });
      } catch (e) { report("event", e); }
    },
    meta: function () {
      var hooks = {}, hk = Object.keys(hooksOf()), commands = [], ck = Object.keys(commandsOf());
      for (var i = 0; i < hk.length; i++) { var h = hooksOf()[hk[i]]; hooks[hk[i]] = { label: h && typeof h === "object" ? label(h.label) : undefined }; }
      for (var j = 0; j < ck.length; j++) { var c = commandsOf()[ck[j]]; commands.push({ id: ck[j], label: label(c && c.label) || ck[j], keys: c && typeof c.keys === "string" ? c.keys : undefined }); }
      return JSON.stringify({ view: !!(app && typeof app.view === "function"), hooks: hooks, layouts: app && app.layout ? Object.keys(app.layout) : [], commands: commands });
    },
  };
})();
`;
