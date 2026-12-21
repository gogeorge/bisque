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
    "legend details summary progress meter output time abbr svg"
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
  children: SafeChild[];
};
export type SafeChild = SafeElement | string;

export type SanitizeResult = { root: SafeChild[]; nodes: number; dropped: number };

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

export function sanitizeTree(input: unknown): SanitizeResult {
  const state = { nodes: 0, dropped: { n: 0 } };
  const root = children(input, false, 0, state);
  return { root, nodes: state.nodes, dropped: state.dropped.n };
}

type State = { nodes: number; dropped: { n: number } };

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
