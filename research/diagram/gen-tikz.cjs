// Writes ../paper/appendix-architecture.tex: the architecture map as a TikZ picture on
// its own sideways page, from the same layout as the web version (gen.cjs).
const fs = require("node:fs");
const path = require("node:path");
const { B, E } = require("./gen.cjs");

// Text → LaTeX, for pdfLaTeX with any font encoding.
const tex = (s) =>
  String(s)
    .replace(/\\/g, "\\textbackslash{}")
    .replace(/([&%#_{}$])/g, "\\$1")
    .replace(/~/g, "\\textasciitilde{}")
    .replace(/\^/g, "\\textasciicircum{}")
    .replace(/→/g, "$\\rightarrow$")
    .replace(/·/g, "$\\cdot$")
    .replace(/\|/g, "$|$")
    .replace(/…/g, "\\ldots{}")
    .replace(/’/g, "'");
const stereo = (s) => `$\\ll$${tex(s)}$\\gg$`;

const L = [];
const p = (s) => L.push(s);

// Lanes, as in gen.cjs.
const lanes = [
  [12, 20, 290, 1058, "BUILD TIME", "in your repository", 26],
  [328, 20, 564, 552, "HOST APP $\\cdot$ BROWSER", "your app, your users' data", 342],
  [328, 584, 564, 494, "HOST APP $\\cdot$ YOUR SERVER", "your code, your database", 490],
  [918, 20, 344, 1058, "VENDOR $\\cdot$ BISQUE CLOUD", "sees words, names, schemas", 932],
  [1272, 20, 250, 1058, "MODEL PROVIDER", "behind a seam", 1286],
];

p("% Architecture map: generated from the same layout as the web diagram.");
p("% Units are the web diagram's pixels (x=0.75pt, y=-0.75pt); the whole picture is scaled to the page below.");
p("\\begin{tikzpicture}[x=0.75pt,y=-0.75pt,");
p("  edge/.style={-{Stealth[length=5pt,width=4pt]},line width=0.6pt,draw=bqink},");
p("  lbl/.style={font=\\sffamily\\fontsize{8.5}{9}\\selectfont,fill=bqlane,inner sep=1pt,text=bqink},");
p("  bqstep/.style={circle,fill=bqink,text=white,inner sep=0pt,minimum size=16.5pt,font=\\sffamily\\bfseries\\fontsize{8}{8}\\selectfont},");
p("]");
for (const [x, y, w, h, label, sub, lx] of lanes) {
  p(`\\filldraw[fill=bqlane,draw=bqline,line width=0.4pt,rounded corners=7.5pt] (${x},${y}) rectangle (${x + w},${y + h});`);
  p(`\\node[anchor=base west,font=\\ttfamily\\bfseries\\fontsize{9}{9}\\selectfont,text=bqink] at (${lx},${y + 22}) {${label}};`);
  p(`\\node[anchor=base west,font=\\sffamily\\fontsize{9}{9}\\selectfont,text=bqmuted] at (${lx},${y + 38}) {${sub}};`);
}
p("\\draw[bqcustody,line width=1.4pt,dash pattern=on 6pt off 4.5pt] (905,20) -- (905,1078);");
p("\\node[rotate=90,anchor=base,font=\\ttfamily\\bfseries\\fontsize{9}{9}\\selectfont,text=bqcustody] at (918,705) {CUSTODY LINE $\\cdot$ no record crosses};");

for (const e of E) p(`\\draw[edge${e.dashed ? ",dash pattern=on 4pt off 3pt" : ""}] ${e.pts.map(([x, y]) => `(${x},${y})`).join(" -- ")};`);

const COLOR = { you: "bqyou", pkg: "bqpkg", cloud: "bqcloud", ext: "bqext", person: "bqink" };
for (const b of Object.values(B)) {
  const c = COLOR[b.kind];
  const dash = b.kind === "ext" ? ",dash pattern=on 4.5pt off 3pt" : "";
  p(`% ${b.name}`);
  p(`\\begin{scope}`);
  p(`  \\clip[rounded corners=6pt] (${b.x},${b.y}) rectangle (${b.right},${b.bottom});`);
  p(`  \\fill[white] (${b.x},${b.y}) rectangle (${b.right},${b.bottom});`);
  p(`  \\fill[${b.kind === "person" ? "white" : `${c}wash`}] (${b.x},${b.y}) rectangle (${b.right},${b.y + 40});`);
  p(`\\end{scope}`);
  p(`\\draw[${c},line width=1.2pt,rounded corners=6pt${dash}] (${b.x},${b.y}) rectangle (${b.right},${b.bottom});`);
  p(`\\draw[${c},line width=0.8pt] (${b.x},${b.y + 40}) -- (${b.right},${b.y + 40});`);
  p(`\\node[anchor=base west,font=\\ttfamily\\fontsize{7.6}{8}\\selectfont,text=bqmuted] at (${b.x + 12},${b.y + 15}) {${stereo(b.stereo)}};`);
  p(`\\node[anchor=base west,font=\\sffamily\\bfseries\\fontsize{10.3}{11}\\selectfont,text=bqink] at (${b.x + 12},${b.y + 33}) {${tex(b.name)}};`);
  let y = b.y + 44 + 13;
  for (const l of b.lines) {
    p(`\\node[anchor=base west,font=\\sffamily\\fontsize{8.8}{9}\\selectfont,text=bqink] at (${b.x + 12},${y}) {${tex(l)}};`);
    y += 17;
  }
  if (b.methods.length) {
    if (b.lines.length) {
      p(`\\draw[${c},line width=0.5pt,dash pattern=on 2pt off 2pt] (${b.x},${y - 9}) -- (${b.right},${y - 9});`);
      y += 8;
    }
    for (const m of b.methods) {
      p(`\\node[anchor=base west,font=\\ttfamily\\fontsize{8.4}{9}\\selectfont,text=bqink] at (${b.x + 12},${y}) {${tex(m)}};`);
      y += 17;
    }
  }
}

for (const e of E) {
  if (!e.label) continue;
  const anchor = e.anchor === "end" ? "base east" : e.anchor === "middle" ? "base" : "base west";
  p(`\\node[lbl,anchor=${anchor}] at (${e.lat[0]},${e.lat[1]}) {${tex(e.label)}};`);
}
for (const e of E) if (e.n) p(`\\node[bqstep] at (${e.at[0]},${e.at[1]}) {${e.n}};`);
p("\\end{tikzpicture}");
const picture = L.join("\n");

const STEPS = [
  [
    "Set-up, once",
    [
      [
        1,
        "The developer writes the contract: what users may read, which actions they may trigger, and where new things may appear. The CLI can draft it from the database migrations.",
      ],
      [2, "The CLI prints a one-screen review sheet, and a named reviewer signs it for this exact contract version."],
      [3, "\\texttt{bisque push} sends the contract's names and schemas to the conductor. It refuses an unsigned contract and never sends rows."],
    ],
  ],
  [
    "Every request",
    [
      [4, "The user types a request into the composer."],
      [5, "The client gets a 15-minute session token from the host's token route; only the host's server holds the secret key."],
      [6, "The client sends the words, the page context, the contract's hash and the values of fields marked \\texttt{share}."],
      [7, "The conductor checks the token, the rate limits and the token budget, and loads the signed manifest."],
      [
        8,
        "The model receives the contract's reference text and the words. Its only tools are \\texttt{propose\\_spec}, \\texttt{propose\\_theme}, \\texttt{propose\\_automation}, \\texttt{ask} and \\texttt{explain\\_limit}.",
      ],
      [9, "The conductor validates the proposal (one repair turn if needed), keeps it open and returns a declarative spec."],
      [10, "The host validates it again against the contract and the user's role, and the describer explains it in plain words, from code."],
      [11, "The executor runs the spec's query, on data already in the page or through the host's query route on its database, scoped to the tenant."],
      [12, "The rows go to the renderers, which draw a live preview. They stay in the page."],
      [13, "Optionally, the client sends count buckets such as 13--50 rows, never values, so the conductor can repair a spec that rendered badly."],
      [14, "Apply saves the spec as a new revision in the host's database. Undo writes another revision; nothing is overwritten."],
      [15, "An action is checked against the intent's schema, the host's confirm dialog shows the exact values, and the host's own write function runs."],
    ],
  ],
  [
    "On a schedule",
    [
      [
        16,
        "The host's scheduler calls \\texttt{runAutomation} for each saved rule, as its owner: it validates the rule again, queries the host's database, then notifies the owner through the host's channel or calls an intent marked \\texttt{automate}.",
      ],
    ],
  ],
];

const doc = `% ─────────────────────────────────────────────────────────────────────────
% Appendix: architecture map of Bisque. GENERATED by research/diagram/gen-tikz.cjs
% from the layout in research/diagram/gen.cjs; edit those, not this file.
% Used by main.tex:   \\appendix   \\input{appendix-architecture}
% Needs:              \\usepackage{tikz} \\usetikzlibrary{arrows.meta} \\usepackage{rotating}
% ─────────────────────────────────────────────────────────────────────────
\\definecolor{bqink}{HTML}{15191E}
\\definecolor{bqmuted}{HTML}{535A62}
\\definecolor{bqline}{HTML}{D3D4CC}
\\definecolor{bqlane}{HTML}{F1F1EC}
\\definecolor{bqyou}{HTML}{A8552F}\\definecolor{bqyouwash}{HTML}{F6E6DC}
\\definecolor{bqpkg}{HTML}{1A3FB8}\\definecolor{bqpkgwash}{HTML}{E3E8F8}
\\definecolor{bqcloud}{HTML}{17705F}\\definecolor{bqcloudwash}{HTML}{DCEFEA}
\\definecolor{bqext}{HTML}{5D646D}\\definecolor{bqextwash}{HTML}{E8EAEC}
\\definecolor{bqcustody}{HTML}{B02A2A}
% The full text width (both columns), taken before the sideways float swaps the dimensions.
\\newdimen\\bqPortraitW \\bqPortraitW=\\textwidth

\\section{Architecture map}\\label{app:architecture}

Figure~\\ref{fig:architecture} shows every part of the system in the style of a class diagram, and the numbered path a request takes through them. Each box gives the kind of part ($\\ll$stereotype$\\gg$), its name in the code, what it holds, and, below the dotted rule, what it does. Colour gives the owner: \\textcolor{bqyou}{\\textbf{the host's developers}} write or run it, \\textcolor{bqpkg}{\\textbf{a \\sys{} package}} runs inside the host's application, \\textcolor{bqcloud}{\\textbf{the vendor}} runs it as a service, or it is an outside service (dashed). The dashed line between the host and the vendor is the custody line: only words, names and schemas cross it, never a record. Workspace templates and the A2UI export are left out for clarity; both run on the host side of the line. The steps are:

${STEPS.map(([h, items]) => `\\paragraph{${h}.}\n\\begin{description}\\setlength{\\itemsep}{1pt}\n${items.map(([n, t]) => `  \\item[\\textcircled{\\scriptsize ${n}}] ${t}`).join("\n")}\n\\end{description}`).join("\n\n")}

\\begin{sidewaysfigure*}
  \\centering
  \\newsavebox{\\bqarch}%
  \\sbox{\\bqarch}{%
${picture}
  }%
  % Fill the rotated page: as wide as the text block is tall, leaving room for the caption.
  \\newdimen\\bqH \\bqH=\\dimexpr\\bqPortraitW-5\\baselineskip\\relax
  \\ifdim\\dimexpr\\ht\\bqarch*\\linewidth/\\wd\\bqarch\\relax<\\bqH
    \\resizebox{\\linewidth}{!}{\\usebox{\\bqarch}}%
  \\else
    \\resizebox{!}{\\bqH}{\\usebox{\\bqarch}}%
  \\fi
  \\caption{Architecture map of \\sys{}. Boxes are the system's parts, coloured by owner: the host's developers (rust), \\sys{} packages running in the host's application (blue), the vendor's service (green), and the outside model API (dashed grey). Numbers mark the steps listed in Appendix~\\ref{app:architecture}; the dashed red line is the custody line, which no record crosses.}
  \\label{fig:architecture}
\\end{sidewaysfigure*}
`;

const out = path.join(__dirname, "..", "paper", "appendix-architecture.tex");
fs.writeFileSync(out, doc);
console.log("wrote", path.relative(process.cwd(), out));
