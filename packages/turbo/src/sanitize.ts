/**
 * What code may draw. The interpreter hands back a tree of plain data; this
 * turns it into a tree the surface can draw without anything in it being
 * able to load a resource, run script, navigate, submit a form or reach
 * outside the artifact's own box:
 *
 * - tags and attributes come from allowlists (no `<a>`, `<img>`, `<iframe>`,
 *   `<script>`, `<use>`, `<foreignObject>`, no `href`, `src`, `action`,
 *   `style` sheets with `@import` or `@font-face`, no `on*` attributes);
 * - CSS may not name a URL (`url(…)` only as a local `#fragment`), and may
 *   not use the functions that take one (`image-set`, `image`, `element`,
 *   `cross-fade`, `src`, `paint`, `attr`), escapes, or `:host`;
 * - event handlers survive only as numbers the interpreter gave them.
 *
 * Anything else is dropped, and the drop is counted so the preview can say so.
 */

export const HTML_TAGS = new Set(
  (
    "div span p h1 h2 h3 h4 h5 h6 ul ol li dl dt dd table thead tbody tfoot tr th td caption colgroup col section header footer article aside nav main " +
    "figure figcaption blockquote strong em small b i u s mark sub sup code pre kbd br hr label button input select option optgroup textarea form fieldset " +
    "legend details summary progress meter output time abbr svg canvas"
  ).split(" "),
);

export const SVG_TAGS = new Set(
  "svg g path rect circle ellipse line polyline polygon text tspan defs lineargradient radialgradient stop clippath mask pattern marker title desc".split(" "),
);

/** SVG tag names as the DOM spells them. */
const SVG_CASE: Record<string, string> = { lineargradient: "linearGradient", radialgradient: "radialGradient", clippath: "clipPath" };

const GLOBAL_ATTRS = new Set(["class", "id", "title", "role", "tabindex", "lang", "dir", "hidden"]);
const HTML_ATTRS = new Set([
  "value",
  "checked",
  "disabled",
  "readonly",
  "placeholder",
  "type",
  "min",
  "max",
  "step",
  "name",
  "for",
  "colspan",
  "rowspan",
  "selected",
  "multiple",
  "rows",
  "cols",
  "open",
  "maxlength",
  "minlength",
  "size",
  "wrap",
  "start",
  "reversed",
  "span",
  "headers",
  "scope",
  "datetime",
  "low",
  "high",
  "optimum",
  "label",
  "width",
  "height",
]);
const SVG_ATTRS = new Set(
  (
    "viewbox preserveaspectratio x y dx dy width height cx cy r rx ry x1 y1 x2 y2 fx fy points d fill stroke stroke-width stroke-dasharray stroke-dashoffset " +
    "stroke-linecap stroke-linejoin stroke-opacity stroke-miterlimit fill-opacity fill-rule clip-rule opacity transform text-anchor dominant-baseline " +
    "alignment-baseline font-size font-weight font-family font-style letter-spacing offset stop-color stop-opacity gradienttransform gradientunits " +
    "spreadmethod clip-path mask marker-start marker-mid marker-end markerwidth markerheight refx refy orient markerunits patternunits " +
    "patterncontentunits patterntransform maskunits maskcontentunits clippathunits pathlength textlength lengthadjust visibility display " +
    "vector-effect shape-rendering paint-order"
  ).split(" "),
);
/** Attributes the DOM spells in camelCase. */
const ATTR_CASE: Record<string, string> = {
  viewbox: "viewBox",
  preserveaspectratio: "preserveAspectRatio",
  gradienttransform: "gradientTransform",
  gradientunits: "gradientUnits",
  spreadmethod: "spreadMethod",
  markerwidth: "markerWidth",
  markerheight: "markerHeight",
  refx: "refX",
  refy: "refY",
  markerunits: "markerUnits",
  patternunits: "patternUnits",
  patterncontentunits: "patternContentUnits",
  patterntransform: "patternTransform",
  maskunits: "maskUnits",
  maskcontentunits: "maskContentUnits",
  clippathunits: "clipPathUnits",
  pathlength: "pathLength",
  textlength: "textLength",
  lengthadjust: "lengthAdjust",
};
/** React-style prop names, so code written the way models usually write it keeps working. */
const PROP_ALIASES: Record<string, string> = { classname: "class", htmlfor: "for", tabindex: "tabindex", readonly: "readonly", maxlength: "maxlength" };
const BOOLEAN_ATTRS = new Set(["checked", "disabled", "readonly", "selected", "multiple", "open", "hidden", "reversed"]);
const INPUT_TYPES = new Set(["text", "number", "range", "checkbox", "radio", "date", "month", "week", "time", "datetime-local", "color", "search", "button", "submit", "reset"]);
const BUTTON_TYPES = new Set(["button", "submit", "reset"]);

export const EVENT_NAMES = ["click", "dblclick", "input", "change", "submit", "keydown", "keyup", "mouseenter", "mouseleave", "focus", "blur"] as const;
export type TurboEventName = (typeof EVENT_NAMES)[number];
const EVENTS = new Set<string>(EVENT_NAMES);

export type SafeElement = {
  tag: string;
  svg: boolean;
  attrs: Record<string, string>;
  style?: string;
  /** Live properties of form controls, set as properties rather than attributes. */
  value?: string;
  checked?: boolean;
  on?: Partial<Record<TurboEventName, number>>;
  /** A canvas's drawing, as checked commands the surface replays on a 2D context. */
  paint?: PaintCommand[];
  children: SafeChild[];
};
export type SafeChild = SafeElement | string;

export type SanitizeResult = { root: SafeChild[]; nodes: number; dropped: number };
export type SanitizeOptions = {
  /** The host's own icons, by name: SVG path data on a 24×24 grid. They add to (or replace) the built-in set. */
  icons?: Record<string, string>;
  /** Drop `canvas` elements (the app turned canvas drawing off). */
  noCanvas?: boolean;
  /** Drop `icon` elements (the app turned icons off). */
  noIcons?: boolean;
};

// ── Canvas ───────────────────────────────────────────────────────────────────

/** One drawing command: an operation name and its arguments. */
export type PaintCommand = [string, ...(string | number | boolean | number[])[]];
/** Commands per draw, across every canvas in it, and the largest canvas side. */
export const MAX_PAINT = 200_000;
export const MAX_CANVAS = 4096;

type Arg = "n" | "color" | "font" | "text" | "bool?" | "n?" | "dash" | readonly string[];
const ALIGN = ["left", "right", "center", "start", "end"] as const;
const BASELINE = ["top", "hanging", "middle", "alphabetic", "ideographic", "bottom"] as const;
/**
 * What a canvas may do: set paint state, build paths, fill, stroke and write
 * text. Nothing that reads pixels back (getImageData, toDataURL), draws
 * images, or takes a pattern or filter that could name a resource.
 */
const PAINT_OPS: Record<string, readonly Arg[]> = {
  fillStyle: ["color"],
  strokeStyle: ["color"],
  lineWidth: ["n"],
  globalAlpha: ["n"],
  font: ["font"],
  textAlign: [ALIGN],
  textBaseline: [BASELINE],
  lineCap: [["butt", "round", "square"]],
  lineJoin: [["round", "bevel", "miter"]],
  setLineDash: ["dash"],
  beginPath: [],
  closePath: [],
  moveTo: ["n", "n"],
  lineTo: ["n", "n"],
  rect: ["n", "n", "n", "n"],
  arc: ["n", "n", "n", "n", "n", "bool?"],
  arcTo: ["n", "n", "n", "n", "n"],
  ellipse: ["n", "n", "n", "n", "n", "n", "n", "bool?"],
  quadraticCurveTo: ["n", "n", "n", "n"],
  bezierCurveTo: ["n", "n", "n", "n", "n", "n"],
  fill: [],
  stroke: [],
  clip: [],
  fillRect: ["n", "n", "n", "n"],
  strokeRect: ["n", "n", "n", "n"],
  clearRect: ["n", "n", "n", "n"],
  fillText: ["text", "n", "n", "n?"],
  strokeText: ["text", "n", "n", "n?"],
  save: [],
  restore: [],
  translate: ["n", "n"],
  scale: ["n", "n"],
  rotate: ["n"],
};

function paintCommand(x: unknown): PaintCommand | null {
  if (!Array.isArray(x) || typeof x[0] !== "string") return null;
  const spec = PAINT_OPS[x[0]];
  if (!spec) return null;
  const args = x.slice(1);
  const required = spec.filter((a) => a !== "bool?" && a !== "n?").length;
  if (args.length < required || args.length > spec.length) return null;
  const out: PaintCommand = [x[0]];
  for (let i = 0; i < args.length; i++) {
    const kind = spec[i];
    const v = args[i];
    if (kind === "n" || kind === "n?") {
      if (typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) > 1e7) return null;
    } else if (kind === "bool?") {
      if (typeof v !== "boolean") return null;
    } else if (kind === "color" || kind === "font") {
      if (typeof v !== "string" || v.length > (kind === "font" ? 120 : 60) || !safeCssText(v) || /url\s*\(/i.test(v)) return null;
    } else if (kind === "text") {
      if (typeof v !== "string") return null;
      out.push(v.slice(0, 500));
      continue;
    } else if (kind === "dash") {
      if (!Array.isArray(v) || v.length > 16 || !v.every((d) => typeof d === "number" && Number.isFinite(d) && d >= 0 && d < 1e4)) return null;
    } else if (!kind.includes(v as string)) return null;
    out.push(v as PaintCommand[1]);
  }
  return out;
}

// ── Icons ────────────────────────────────────────────────────────────────────

/** A small built-in icon set (stroke icons on a 24×24 grid), drawn with `h("icon", { name })`. */
export const ICONS: Record<string, string> = {
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  x: "M6 6l12 12M18 6L6 18",
  check: "M5 12l5 5L19 7",
  "arrow-up": "M12 19V5M6 11l6-6 6 6",
  "arrow-down": "M12 5v14M6 13l6 6 6-6",
  "arrow-left": "M19 12H5M11 6l-6 6 6 6",
  "arrow-right": "M5 12h14M13 6l6 6-6 6",
  "chevron-up": "M6 15l6-6 6 6",
  "chevron-down": "M6 9l6 6 6-6",
  "chevron-left": "M15 6l-6 6 6 6",
  "chevron-right": "M9 6l6 6-6 6",
  search: "M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14zM16 16l4 4",
  star: "M12 3l2.8 5.9 6.2.8-4.6 4.3 1.2 6.2L12 17.3l-5.6 2.9 1.2-6.2L3 9.7l6.2-.8z",
  alert: "M12 3L2 20h20zM12 10v4M12 17v.5",
  info: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM12 11v6M12 7v.5",
  clock: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM12 7v5l3 3",
  calendar: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13",
  edit: "M4 20h4L19 9l-4-4L4 16zM14 6l4 4",
  filter: "M4 5h16l-6 8v6l-4-2v-4z",
  download: "M12 4v11M7 10l5 5 5-5M5 20h14",
  upload: "M12 20V9M7 14l5-5 5 5M5 4h14",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  dot: "M12 10a2 2 0 1 0 0 4a2 2 0 1 0 0-4z",
  box: "M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10",
  truck: "M3 6h11v10H3zM14 10h4l3 3v3h-7zM7 17a2 2 0 1 0 0 4a2 2 0 1 0 0-4zM17 17a2 2 0 1 0 0 4a2 2 0 1 0 0-4z",
  chart: "M4 20V4M4 20h16M8 16v-5M12 16V8M16 16v-8",
  bell: "M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 20h4",
  user: "M12 4a4 4 0 1 0 0 8a4 4 0 1 0 0-8zM4 21a8 8 0 0 1 16 0",
  home: "M3 11l9-7 9 7M5 10v10h14V10",
  note: "M5 3h10l4 4v14H5zM14 3v5h5M8 13h8M8 17h6",
};
/** Path data only: commands, numbers, separators. */
const PATH_DATA = /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s+\-eE]{1,4000}$/;
/** Host icons that are plain path data; anything else is left out. */
export function safeIcons(icons: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, d] of Object.entries(icons ?? {})) if (/^[a-z0-9-]{1,40}$/.test(k) && typeof d === "string" && PATH_DATA.test(d)) out[k] = d;
  return out;
}

/** Limits on what one draw may hold. */
export const MAX_NODES = 5_000;
export const MAX_DEPTH = 64;
export const MAX_TEXT = 20_000;
export const MAX_CSS = 100_000;

// ── CSS ──────────────────────────────────────────────────────────────────────

/** Functions and words that can load something, run something, or read the page; `url(` is handled on its own. */
const CSS_BANNED = [
  /image-set\s*\(/i,
  /(?:^|[^\w-])image\s*\(/i,
  /(?:^|[^\w-])element\s*\(/i,
  /cross-fade\s*\(/i,
  /(?:^|[^\w-])src\s*\(/i,
  /paint\s*\(/i,
  /(?:^|[^\w-])attr\s*\(/i,
  /expression\s*\(/i,
  /javascript\s*:/i,
  /vbscript\s*:/i,
  /-moz-binding/i,
  /(?:^|[^\w-])behavior\s*:/i,
];
const URL_CALL = /url\s*\(/gi;
const LOCAL_URL = /^url\(\s*#[A-Za-z][\w-]*\s*\)/i;

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?(\*\/|$)/g, " ");

/** True when a CSS text names no resource and uses no escape that could hide one. */
export function safeCssText(text: string): boolean {
  if (/[\\<\0]/.test(text)) return false;
  if (CSS_BANNED.some((re) => re.test(text))) return false;
  for (const m of text.matchAll(URL_CALL)) if (!LOCAL_URL.test(text.slice(m.index))) return false;
  return true;
}

const camelToKebab = (s: string) => (s.startsWith("--") ? s : s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`));
const PROPERTY = /^(--[A-Za-z0-9_-]{1,60}|-?[a-z][a-z0-9-]{0,60})$/;

/** An inline style, as an object or a string, as safe declaration text; unsafe declarations are left out. */
export function sanitizeStyle(style: unknown, dropped: { n: number }): string | undefined {
  const decls: [string, string][] = [];
  if (typeof style === "string") {
    for (const part of stripComments(style).split(";")) {
      const i = part.indexOf(":");
      if (i < 0) continue;
      decls.push([part.slice(0, i).trim(), part.slice(i + 1).trim()]);
    }
  } else if (style && typeof style === "object" && !Array.isArray(style)) {
    for (const [k, v] of Object.entries(style as Record<string, unknown>)) {
      if (v === null || v === undefined || v === false || v === "") continue;
      if (typeof v !== "string" && typeof v !== "number") {
        dropped.n++;
        continue;
      }
      decls.push([camelToKebab(k), String(typeof v === "number" && needsPx(k) ? `${v}px` : v)]);
    }
  } else return undefined;
  const out: string[] = [];
  for (const [prop, raw] of decls) {
    const value = stripComments(raw).trim();
    if (!PROPERTY.test(prop) || !value || value.length > 1000 || /[;{}@]/.test(value) || !safeCssText(value)) {
      dropped.n++;
      continue;
    }
    out.push(`${prop}: ${value}`);
  }
  return out.length ? out.join("; ") : undefined;
}

/** Numbers in a style object mean pixels for lengths, as in React. */
const UNITLESS = new Set([
  "opacity",
  "zIndex",
  "fontWeight",
  "lineHeight",
  "flex",
  "flexGrow",
  "flexShrink",
  "order",
  "zoom",
  "gridRow",
  "gridColumn",
  "fillOpacity",
  "strokeOpacity",
  "strokeWidth",
]);
const needsPx = (k: string) => !k.startsWith("--") && !UNITLESS.has(k) && !UNITLESS.has(k.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()));

const ALLOWED_AT_RULES = new Set(["media", "keyframes", "-webkit-keyframes", "supports", "container", "layer"]);

/**
 * The artifact's stylesheet. It is scoped by the shadow root it is drawn
 * in; `:host` is refused so it cannot style the box it is drawn into, and
 * only at-rules that load nothing are allowed. A sheet that breaks a rule
 * is refused whole, with the reason.
 */
export function sanitizeStylesheet(css: unknown): { css: string; refused?: string } {
  if (css === undefined || css === null || css === "") return { css: "" };
  if (typeof css !== "string") return { css: "", refused: "css must be a string" };
  if (css.length > MAX_CSS) return { css: "", refused: "css is too long" };
  const text = stripComments(css);
  if (!safeCssText(text)) return { css: "", refused: "css may not use url(), escapes or functions that load resources" };
  if (/:host|::slotted|::part|:root/i.test(text)) return { css: "", refused: "css may not style :host, :root, slots or parts" };
  for (const m of text.matchAll(/@([A-Za-z-]+)/g)) if (!ALLOWED_AT_RULES.has(m[1].toLowerCase())) return { css: "", refused: `@${m[1]} is not allowed` };
  return { css: text };
}

// ── Tree ─────────────────────────────────────────────────────────────────────

/** The plain node shape the interpreter sends: tag, props, handler ids, children. */
type RawNode = { t?: unknown; p?: unknown; on?: unknown; c?: unknown };

const ATTR_NAME = /^(aria|data)-[a-z0-9_.-]{1,40}$/;
const SVG_PAINT_ATTRS = new Set(["fill", "stroke", "clip-path", "mask", "marker-start", "marker-mid", "marker-end"]);

function attrValue(name: string, v: unknown): string | null {
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : null;
  if (typeof v !== "string") return null;
  if (v.length > 2000 || /[\0]/.test(v)) return null;
  if (/url\s*\(/i.test(v)) return SVG_PAINT_ATTRS.has(name) && /^url\(\s*#[A-Za-z][\w-]*\s*\)$/i.test(v.trim()) ? v.trim() : null;
  if (/javascript\s*:|vbscript\s*:|data\s*:/i.test(v)) return null;
  return v;
}

export function sanitizeTree(input: unknown, opts: SanitizeOptions = {}): SanitizeResult {
  const state: State = { nodes: 0, dropped: { n: 0 }, paint: 0, icons: { ...ICONS, ...safeIcons(opts.icons) }, noCanvas: opts.noCanvas, noIcons: opts.noIcons };
  const root = children(input, false, 0, state);
  return { root, nodes: state.nodes, dropped: state.dropped.n };
}

type State = { nodes: number; dropped: { n: number }; paint: number; icons: Record<string, string>; noCanvas?: boolean; noIcons?: boolean };

/** `h("icon", { name, size, title })`: one of the icons, as an SVG the code could not have shaped itself. */
function icon(props: Record<string, unknown>, s: State): SafeElement | null {
  const d = typeof props.name === "string" ? s.icons[props.name] : undefined;
  if (!d) {
    s.dropped.n++;
    return null;
  }
  s.nodes += 2;
  const size = typeof props.size === "number" && props.size > 0 && props.size <= 256 ? String(props.size) : "16";
  const attrs: Record<string, string> = {
    viewBox: "0 0 24 24",
    width: size,
    height: size,
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  };
  if (typeof props.class === "string" && props.class.length < 200) attrs.class = props.class;
  const title = typeof props.title === "string" ? props.title.slice(0, 200) : "";
  if (title) attrs.role = "img";
  else attrs["aria-hidden"] = "true";
  const kids: SafeChild[] = [{ tag: "path", svg: true, attrs: { d }, children: [] }];
  if (title) kids.unshift({ tag: "title", svg: true, attrs: {}, children: [title] });
  return { tag: "svg", svg: true, attrs, children: kids };
}

function children(input: unknown, svg: boolean, depth: number, s: State): SafeChild[] {
  const list = Array.isArray(input) ? input : [input];
  const out: SafeChild[] = [];
  for (const x of list) {
    if (s.nodes >= MAX_NODES) {
      s.dropped.n++;
      break;
    }
    if (typeof x === "string") {
      s.nodes++;
      out.push(x.length > MAX_TEXT ? x.slice(0, MAX_TEXT) : x);
    } else if (typeof x === "number") {
      s.nodes++;
      out.push(String(x));
    } else if (x && typeof x === "object" && !Array.isArray(x)) {
      const el = element(x as RawNode, svg, depth, s);
      if (el) out.push(el);
    } else if (x !== null && x !== undefined && x !== false && x !== true) s.dropped.n++;
  }
  return out;
}

function element(n: RawNode, parentSvg: boolean, depth: number, s: State): SafeElement | null {
  if (depth >= MAX_DEPTH || typeof n.t !== "string") {
    s.dropped.n++;
    return null;
  }
  const lower = n.t.toLowerCase();
  if ((lower === "icon" && s.noIcons) || (lower === "canvas" && s.noCanvas)) {
    s.dropped.n++;
    return null;
  }
  if (lower === "icon") return icon(n.p && typeof n.p === "object" && !Array.isArray(n.p) ? (n.p as Record<string, unknown>) : {}, s);
  // SVG elements only inside <svg>; HTML only outside it (there is no foreignObject).
  const svg = lower === "svg" || parentSvg;
  if (svg ? !SVG_TAGS.has(lower) : !HTML_TAGS.has(lower)) {
    s.dropped.n++;
    return null;
  }
  s.nodes++;
  const tag = svg ? (SVG_CASE[lower] ?? lower) : lower;
  const el: SafeElement = { tag, svg, attrs: {}, children: [] };
  const props = n.p && typeof n.p === "object" && !Array.isArray(n.p) ? (n.p as Record<string, unknown>) : {};
  for (const [rawName, v] of Object.entries(props)) {
    let name = rawName.toLowerCase();
    name = PROP_ALIASES[name] ?? name;
    if (name === "style") {
      const st = sanitizeStyle(v, s.dropped);
      if (st) el.style = st;
      continue;
    }
    if (name === "key" || name === "children" || v === undefined || v === null) continue;
    if (name === "paint" && tag === "canvas") {
      const cmds: PaintCommand[] = [];
      for (const c of Array.isArray(v) ? v : []) {
        if (s.paint >= MAX_PAINT) {
          s.dropped.n++;
          break;
        }
        const ok = paintCommand(c);
        if (ok) {
          cmds.push(ok);
          s.paint++;
        } else s.dropped.n++;
      }
      el.paint = cmds;
      continue;
    }
    if (tag === "canvas" && (name === "width" || name === "height")) {
      const px = Number(v);
      if (Number.isFinite(px) && px > 0 && px <= MAX_CANVAS) el.attrs[name] = String(Math.round(px));
      else s.dropped.n++;
      continue;
    }
    // React-style camelCase SVG names (strokeWidth) become the attribute (stroke-width).
    if (svg && !SVG_ATTRS.has(name)) name = camelToKebab(rawName).toLowerCase();
    const allowed = GLOBAL_ATTRS.has(name) || ATTR_NAME.test(name) || (svg ? SVG_ATTRS.has(name) : HTML_ATTRS.has(name));
    if (!allowed) {
      s.dropped.n++;
      continue;
    }
    if (!svg && (name === "value" || name === "checked") && (tag === "input" || tag === "textarea" || tag === "select")) {
      if (name === "value") el.value = String(v);
      else el.checked = !!v;
      continue;
    }
    if (BOOLEAN_ATTRS.has(name)) {
      if (v === true || v === "" || v === name) el.attrs[name] = "";
      continue;
    }
    if (typeof v === "boolean") {
      if (name.startsWith("aria-") || name.startsWith("data-")) el.attrs[name] = String(v);
      continue;
    }
    if (name === "type") {
      const t = String(v).toLowerCase();
      if (tag === "input" ? !INPUT_TYPES.has(t) : tag === "button" ? !BUTTON_TYPES.has(t) : true) {
        s.dropped.n++;
        continue;
      }
    }
    const value = attrValue(name, v);
    if (value === null) {
      s.dropped.n++;
      continue;
    }
    el.attrs[svg ? (ATTR_CASE[name] ?? name) : name] = value;
  }
  if (n.on && typeof n.on === "object" && !Array.isArray(n.on)) {
    const on: SafeElement["on"] = {};
    for (const [ev, id] of Object.entries(n.on as Record<string, unknown>)) {
      const name = ev.toLowerCase().replace(/^on/, "") as TurboEventName;
      if (EVENTS.has(name) && Number.isInteger(id) && (id as number) >= 0) on[name] = id as number;
      else s.dropped.n++;
    }
    if (Object.keys(on).length) el.on = on;
  }
  el.children = children(n.c ?? [], svg, depth + 1, s);
  return el;
}
