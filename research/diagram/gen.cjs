// Generates bisque-architecture.html: a class-style map of Bisque's parts and
// the numbered path a request takes through them. Usage: node gen.cjs
const fs = require("node:fs");
const path = require("node:path");

const LINE = 17;
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// ── Boxes ────────────────────────────────────────────────────────────────
// kind: person | you | pkg | cloud | ext
const B = {};
function box(id, kind, x, y, w, stereo, name, lines = [], methods = []) {
  const h = 44 + lines.length * LINE + (methods.length ? (lines.length ? 8 : 0) + methods.length * LINE : 0) + 10;
  B[id] = { id, kind, x, y, w, h, stereo, name, lines, methods, cx: x + w / 2, bottom: y + h, right: x + w };
}

// Build time (your repository)
box("dev", "person", 24, 70, 262, "person", "Developer", ["writes the contract", "adds the provider and a slot"]);
box(
  "contract",
  "you",
  24,
  190,
  262,
  "file · you write it",
  "Contract  (bisque.config.ts)",
  ["resources: fields, refs, share", "intents: args, policy, confirm", "metrics: sums, filters, ratios", "slots · context · theme", "automations: channels, cadence"],
  ["toManifest() → names + schemas"],
);
box("cli", "pkg", 24, 380, 262, "tool · @bisque/cli", "CLI", [], ["introspect --from supabase", 'review --sign "name"', "check   (the CI gate)", "push   (names + schemas)"]);
box("reviewer", "person", 24, 550, 262, "person", "Reviewer", ["reads the review sheet", "signs for this contract hash"]);

// Host app, in the user's browser
box("user", "person", 350, 70, 240, "person", "User", ["asks in plain language"]);
box(
  "provider",
  "pkg",
  350,
  160,
  240,
  "@bisque/react",
  "BisqueProvider + Composer",
  ["config: Contract", "executor: Executor", "store: ArtifactStore", "conductor: ConductorClient", "identity · role"],
  ["openComposer()", "apply() · revert()"],
);
box(
  "executor",
  "pkg",
  350,
  380,
  240,
  "interface · @bisque/ir",
  "Executor",
  ["memoryExecutor: data in page", "remoteExecutor: asks server"],
  ["run(ir) → rows, total", "distinct(field)"],
);
box("client", "pkg", 630, 70, 240, "@bisque/react", "ConductorClient", ["caches the session token"], ["propose(request)", "diagnostics(id, buckets)"]);
box("validator", "pkg", 630, 215, 240, "@bisque/spec", "Validator + Describer", ["the app has the final say"], ["validateDraft(draft, role)", "describeDraft() → words, checks"]);
box(
  "renderers",
  "pkg",
  630,
  370,
  240,
  "@bisque/react",
  "Renderers + IntentRunner",
  ["sankey · bar · line · table", "kpi · grid · actionTable"],
  ["runIntent(name, args)", "ConfirmDialog(exact args)"],
);

// Host app, on your server
box("query", "you", 350, 630, 240, "route · you mount it", "Query route", ["re-validates, scopes to tenant"], ["serveQuery(req, role, load)", "serveSql(req, role, db)"]);
box("db", "you", 350, 775, 240, "your database", "Host database", ["records: they never leave", "artifacts, templates: revisions"]);
box("scheduler", "you", 350, 895, 240, "cron · you run it", "Scheduler", ["isDue → query → notify | act"], ["runAutomation(rule, owner)"]);
box("intents", "you", 630, 630, 240, "you write them", "Intent handlers", ["your own write functions", "e.g. campaign.draft"]);
box("token", "you", 630, 750, 240, "route · you write it", "Token route", ["holds the secret key", "15-minute session token"], ["mintBisqueToken(session)"]);
box("channels", "you", 630, 895, 240, "you write them", "Channels", ["email · inbox · chat", "only to the rule’s owner"]);

// Vendor: Bisque cloud
box(
  "conductor",
  "cloud",
  985,
  70,
  262,
  "service · Bisque cloud",
  "Conductor",
  ["verifies token, validates, 1 repair", "tools: propose_spec, propose_theme,", "propose_automation, ask,", "explain_limit  (no write tool)"],
  ["POST /v1/propose", "POST /v1/proposals/:id/diagnostics", "POST /v1/apps/:app/contracts"],
);
box("registry", "cloud", 985, 300, 262, "store", "ContractRegistry", ["manifests + signed review", "by app and contract hash"]);
box("limiter", "cloud", 985, 420, 262, "seam", "Limiter", ["per user · per tenant", "tokens per day, else 429"]);
box("proposals", "cloud", 985, 540, 262, "seam", "ProposalStore", ["open proposals, for repair", "expire after a while"]);
box("usage", "cloud", 985, 660, 262, "seam", "UsageSink", ["calls · tokens · latency", "never record values"]);

// Model provider
box("model", "cloud", 1290, 70, 214, "seam · in the conductor", "ModelProvider", ["Anthropic · OpenAI · Gemini", "fallbackProvider"], ["complete(system, tools, msgs)"]);
box("llm", "ext", 1290, 240, 214, "external", "Model API", ["sees words + schema", "never sees a record"]);

// Overlap check inside each lane.
const ids = Object.keys(B);
for (const a of ids)
  for (const b of ids) {
    if (a >= b) continue;
    const p = B[a];
    const q = B[b];
    if (p.x < q.right && q.x < p.right && p.y < q.bottom + 8 && q.y < p.bottom + 8) throw new Error(`boxes ${a} and ${b} overlap or touch`);
  }

// ── Edges ────────────────────────────────────────────────────────────────
// pts: polyline points; n: step badge; at: badge position; label + label position
const E = [];
const edge = (pts, o = {}) => E.push({ pts, ...o });
const {
  dev,
  contract,
  cli,
  reviewer,
  user,
  provider,
  executor,
  client,
  validator,
  renderers,
  query,
  db,
  scheduler,
  intents,
  token,
  channels,
  conductor,
  registry,
  limiter,
  proposals,
  usage,
  model,
  llm,
} = B;

edge(
  [
    [dev.cx, dev.bottom],
    [contract.cx, contract.y],
  ],
  { n: 1, at: [dev.cx - 22, (dev.bottom + contract.y) / 2], label: "writes", lat: [dev.cx + 10, (dev.bottom + contract.y) / 2 + 4] },
);
edge(
  [
    [contract.cx, contract.bottom],
    [cli.cx, cli.y],
  ],
  { label: "reads", lat: [contract.cx + 10, (contract.bottom + cli.y) / 2 + 4] },
);
edge(
  [
    [cli.cx, cli.bottom],
    [reviewer.cx, reviewer.y],
  ],
  { n: 2, at: [cli.cx - 22, (cli.bottom + reviewer.y) / 2], label: "prints the sheet · signs", lat: [cli.cx + 10, (cli.bottom + reviewer.y) / 2 + 4] },
);
edge(
  [
    [cli.right, 470],
    [312, 470],
    [312, 1062],
    [950, 1062],
    [950, registry.y + 44],
    [registry.x, registry.y + 44],
  ],
  { n: 3, at: [560, 1062], label: "push: names + schemas, never rows", lat: [585, 1056], cross: true },
);

edge(
  [
    [user.cx, user.bottom],
    [provider.cx, provider.y],
  ],
  { n: 4, at: [user.cx - 22, (user.bottom + provider.y) / 2], label: "asks", lat: [user.cx + 10, (user.bottom + provider.y) / 2 + 4] },
);
edge(
  [
    [provider.right, 172],
    [client.x, 172],
  ],
  {},
);
edge(
  [
    [client.right, 178],
    [886, 178],
    [886, 806],
    [token.right, 806],
  ],
  { n: 5, at: [886, 560], label: "gets a token", lat: [878, 590], anchor: "end" },
);
edge(
  [
    [client.right, 96],
    [conductor.x, 96],
  ],
  { n: 6, at: [890, 96], label: "propose", lat: [914, 89], cross: true },
);
edge(
  [
    [conductor.cx, conductor.bottom],
    [registry.cx, registry.y],
  ],
  { n: 7, at: [conductor.cx - 22, (conductor.bottom + registry.y) / 2], label: "load signed manifest", lat: [conductor.cx + 10, (conductor.bottom + registry.y) / 2 + 4] },
);
edge(
  [
    [conductor.right, 230],
    [1254, 230],
    [1254, usage.y + 44],
    [usage.right, usage.y + 44],
  ],
  {},
);
edge(
  [
    [1254, limiter.y + 44],
    [limiter.right, limiter.y + 44],
  ],
  {},
);
edge(
  [
    [1254, proposals.y + 44],
    [proposals.right, proposals.y + 44],
  ],
  {},
);
edge(
  [
    [conductor.right, 104],
    [model.x, 104],
  ],
  { n: 8, at: [1268, 132] },
);
edge(
  [
    [model.x, 160],
    [conductor.right, 160],
  ],
  {},
);
edge(
  [
    [model.cx, model.bottom],
    [llm.cx, llm.y],
  ],
  { label: "API call", lat: [model.cx + 10, (model.bottom + llm.y) / 2 + 4] },
);
edge(
  [
    [conductor.x, 136],
    [client.right, 136],
  ],
  { n: 9, at: [890, 136], label: "spec", lat: [914, 129], cross: true },
);
edge(
  [
    [provider.right, 280],
    [validator.x, 280],
  ],
  { n: 10, at: [610, 262], label: "", lat: [0, 0] },
);
edge(
  [
    [provider.cx, provider.bottom],
    [executor.cx, executor.y],
  ],
  { n: 11, at: [provider.cx - 22, (provider.bottom + executor.y) / 2], label: "run(ir)", lat: [provider.cx + 10, (provider.bottom + executor.y) / 2 + 4] },
);
edge(
  [
    [executor.cx, executor.bottom],
    [query.cx, query.y],
  ],
  { label: "remote: POST query", lat: [executor.cx + 10, 560] },
);
edge(
  [
    [query.cx, query.bottom],
    [db.cx, db.y],
  ],
  { label: "scoped SQL", lat: [query.cx + 10, (query.bottom + db.y) / 2 + 4] },
);
edge(
  [
    [executor.right, 445],
    [renderers.x, 445],
  ],
  { n: 12, at: [610, 427], label: "", lat: [0, 0] },
);
edge(
  [
    [client.right, 162],
    [conductor.x, 162],
  ],
  { n: 13, at: [890, 162], label: "buckets", lat: [914, 156], cross: true, dashed: true },
);
edge(
  [
    [provider.x, 320],
    [338, 320],
    [338, 819],
    [db.x, 819],
  ],
  { n: 14, at: [338, 700] },
);
edge(
  [
    [renderers.cx, renderers.bottom],
    [intents.cx, intents.y],
  ],
  { n: 15, at: [renderers.cx - 22, 565], label: "confirm → call", lat: [renderers.cx + 10, 560] },
);
edge(
  [
    [scheduler.cx, scheduler.y],
    [db.cx, db.bottom],
  ],
  { label: "query", lat: [scheduler.cx + 10, (scheduler.y + db.bottom) / 2 + 4] },
);
edge(
  [
    [scheduler.right, 943],
    [channels.x, 943],
  ],
  { n: 16, at: [610, 925], label: "", lat: [0, 0] },
);

// gen-tikz.cjs requires this file for the layout; the SVG is written only when run directly.
module.exports = { B, E };
if (require.main === module) writeSvg();

function writeSvg() {
  // ── SVG ──────────────────────────────────────────────────────────────────
  const W = 1530;
  const H = 1090;
  const out = [];
  out.push(
    `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Class-style map of Bisque: the developer’s contract and CLI, the host app in the browser and on its server, the Bisque cloud conductor and the model provider, with 16 numbered steps from writing the contract to a request, a saved view, an action and an automation. A dashed custody line separates the host from the vendor; only words, names and schemas cross it.">`,
  );
  out.push(
    `<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="currentColor"/></marker></defs>`,
  );

  // Lanes
  const lane = (x, y, w, h, label, sub, lx = x + 14) => {
    out.push(`<rect class="lane" x="${x}" y="${y}" width="${w}" height="${h}" rx="10"/>`);
    out.push(`<text class="lane-label" x="${lx}" y="${y + 22}">${esc(label)}</text>`);
    if (sub) out.push(`<text class="lane-sub" x="${lx}" y="${y + 38}">${esc(sub)}</text>`);
  };
  lane(12, 20, 290, 1058, "BUILD TIME", "in your repository");
  lane(328, 20, 564, 552, "HOST APP · BROWSER", "your app, your users’ data");
  lane(328, 584, 564, 494, "HOST APP · YOUR SERVER", "your code, your database", 490);
  lane(918, 20, 344, 1058, "VENDOR · BISQUE CLOUD", "sees words, names, schemas");
  lane(1272, 20, 250, 1058, "MODEL PROVIDER", "behind a seam");

  // Custody line
  out.push(`<line class="custody" x1="905" y1="20" x2="905" y2="1078"/>`);
  out.push(`<text class="custody-label" transform="translate(918 ${H / 2 + 160}) rotate(-90)" text-anchor="middle">CUSTODY LINE · no record crosses</text>`);

  // Edges first, so boxes paint over line ends.
  for (const e of E) {
    const pts = e.pts.map(([x, y]) => `${x},${y}`).join(" ");
    out.push(`<polyline class="edge${e.dashed ? " dashed" : ""}" points="${pts}" marker-end="url(#arrow)"/>`);
  }

  // Boxes
  for (const b of Object.values(B)) {
    const k = b.kind;
    out.push(`<g class="box k-${k}">`);
    out.push(`<rect class="body" x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="8"/>`);
    out.push(
      `<path class="head" d="M${b.x + 1} ${b.y + 40} V${b.y + 8} Q${b.x + 1} ${b.y + 1} ${b.x + 8} ${b.y + 1} H${b.right - 8} Q${b.right - 1} ${b.y + 1} ${b.right - 1} ${b.y + 8} V${b.y + 40} Z"/>`,
    );
    out.push(`<line class="rule" x1="${b.x}" y1="${b.y + 40}" x2="${b.right}" y2="${b.y + 40}"/>`);
    out.push(`<text class="stereo" x="${b.x + 12}" y="${b.y + 15}">«${esc(b.stereo)}»</text>`);
    out.push(`<text class="name" x="${b.x + 12}" y="${b.y + 33}">${esc(b.name)}</text>`);
    let y = b.y + 44 + 13;
    for (const l of b.lines) {
      out.push(`<text class="field" x="${b.x + 12}" y="${y}">${esc(l)}</text>`);
      y += LINE;
    }
    if (b.methods.length) {
      if (b.lines.length) {
        out.push(`<line class="rule thin" x1="${b.x}" y1="${y - 9}" x2="${b.right}" y2="${y - 9}"/>`);
        y += 8;
      }
      for (const m of b.methods) {
        out.push(`<text class="method" x="${b.x + 12}" y="${y}">${esc(m)}</text>`);
        y += LINE;
      }
    }
    out.push(`</g>`);
  }

  // Edge labels and step badges, on top.
  for (const e of E) {
    if (e.label) out.push(`<text class="edge-label" x="${e.lat[0]}" y="${e.lat[1]}" text-anchor="${e.anchor ?? "start"}">${esc(e.label)}</text>`);
  }
  for (const e of E) {
    if (!e.n) continue;
    const [x, y] = e.at;
    out.push(`<g class="step"><circle cx="${x}" cy="${y}" r="11"/><text x="${x}" y="${y + 4}" text-anchor="middle">${e.n}</text></g>`);
  }
  out.push(`</svg>`);
  const svg = out.join("\n");

  const html = fs.readFileSync(path.join(__dirname, "page.html"), "utf8").replace("<!--SVG-->", svg);
  fs.writeFileSync(path.join(__dirname, "bisque-architecture.html"), html);
  console.log("ok", Object.keys(B).length, "boxes", E.length, "edges");
}
