import { EVENT_NAMES, type SafeChild, type SafeElement, type TurboEventName } from "./sanitize";

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * The box a code artifact draws into: a shadow root on an element the host
 * owns. The element gets inline containment the artifact's CSS cannot
 * reach (its sheet may not name `:host`): `contain: layout paint` makes it
 * the containing block of anything fixed or absolute inside and clips
 * painting to it, and `isolation` keeps its stacking order inside. So code
 * can lay itself out as it likes but cannot cover the host's page, its
 * confirm dialog or its menus.
 */
export const SURFACE_STYLE = "display:block;position:relative;contain:layout paint style;isolation:isolate;overflow:clip;max-width:100%;";

/** A baseline inside the box: inherit the host's type and colours, size controls sensibly. */
const BASE_CSS = `
.bq-turbo{font:inherit;color:inherit;line-height:1.4;overflow-wrap:anywhere}
.bq-turbo *,.bq-turbo *::before,.bq-turbo *::after{box-sizing:border-box}
.bq-turbo button,.bq-turbo input,.bq-turbo select,.bq-turbo textarea{font:inherit}
.bq-turbo svg{max-width:100%}
`;

export type SurfaceEvent = { handler: number; event: TurboEventName; payload: { value?: string; checked?: boolean; key?: string }; trusted: boolean };

export type Surface = {
  draw(tree: SafeChild[], css: string): void;
  destroy(): void;
  /** The shadow root, for tests. */
  readonly root: ShadowRoot;
};

/** Handlers drawn on each element, by event. Kept off the DOM so nothing in the page can read or set them. */
const handlers = new WeakMap<Element, SafeElement["on"]>();

export function createSurface(hostEl: HTMLElement, onEvent: (e: SurfaceEvent) => void): Surface {
  hostEl.setAttribute("style", SURFACE_STYLE);
  const root = hostEl.shadowRoot ?? hostEl.attachShadow({ mode: "open" });
  root.replaceChildren();
  const base = document.createElement("style");
  base.textContent = BASE_CSS;
  const sheet = document.createElement("style");
  const box = document.createElement("div");
  box.className = "bq-turbo";
  root.append(base, sheet, box);

  const bubbling = (type: TurboEventName) => type !== "mouseenter" && type !== "mouseleave" && type !== "focus" && type !== "blur";
  const listener = (type: TurboEventName) => (e: Event) => {
    // Nothing the artifact draws may submit a form or follow anything.
    if (type === "submit") e.preventDefault();
    let el = e.target as Element | null;
    while (el && el !== box) {
      const id = handlers.get(el)?.[type];
      if (id !== undefined) {
        const t = el as HTMLInputElement;
        const payload: SurfaceEvent["payload"] = {};
        if ("value" in t && typeof t.value === "string") payload.value = t.value.slice(0, 10_000);
        if (t.type === "checkbox" || t.type === "radio") payload.checked = !!t.checked;
        if (e instanceof KeyboardEvent) payload.key = e.key.slice(0, 20);
        // A key press only counts as asking for something when it is Enter or Space.
        const trusted = e.isTrusted && (type !== "keydown" || payload.key === "Enter" || payload.key === " ");
        onEvent({ handler: id, event: type, payload, trusted });
        return;
      }
      if (!bubbling(type)) return;
      el = el.parentElement;
    }
  };
  const listeners = EVENT_NAMES.map((type) => {
    const f = listener(type);
    // Capture, so events that do not bubble (focus, mouseenter) still reach the box.
    box.addEventListener(type, f, true);
    return [type, f] as const;
  });
  // Belt and braces: a submit with no handler is stopped too.
  const stopSubmit = (e: Event) => e.preventDefault();
  box.addEventListener("submit", stopSubmit);

  return {
    root,
    draw(tree, css) {
      if (sheet.textContent !== css) sheet.textContent = css;
      patchChildren(box, tree, false);
    },
    destroy() {
      for (const [type, f] of listeners) box.removeEventListener(type, f, true);
      box.removeEventListener("submit", stopSubmit);
      root.replaceChildren();
    },
  };
}

function patchChildren(parent: Element, next: SafeChild[], svg: boolean) {
  const existing = parent.childNodes;
  for (let i = 0; i < next.length; i++) {
    const want = next[i];
    const have = existing[i] as ChildNode | undefined;
    if (typeof want === "string") {
      if (have && have.nodeType === 3) {
        if (have.textContent !== want) have.textContent = want;
      } else {
        const t = document.createTextNode(want);
        if (have) parent.replaceChild(t, have);
        else parent.appendChild(t);
      }
      continue;
    }
    const inSvg = svg || want.svg;
    if (have && have.nodeType === 1 && (have as Element).localName === want.tag && ((have as Element).namespaceURI === SVG_NS) === inSvg)
      patchElement(have as Element, want, inSvg);
    else {
      const el = inSvg ? document.createElementNS(SVG_NS, want.tag) : document.createElement(want.tag);
      patchElement(el, want, inSvg);
      if (have) parent.replaceChild(el, have);
      else parent.appendChild(el);
    }
  }
  while (existing.length > next.length) parent.removeChild(parent.lastChild as ChildNode);
}

function patchElement(el: Element, want: SafeElement, svg: boolean) {
  const attrs = { ...want.attrs, ...(want.style ? { style: want.style } : {}) };
  for (const a of [...el.attributes]) if (!(a.name in attrs)) el.removeAttribute(a.name);
  for (const [k, v] of Object.entries(attrs)) if (el.getAttribute(k) !== v) el.setAttribute(k, v);
  if (want.on) handlers.set(el, want.on);
  else handlers.delete(el);
  // Children first: a select's value needs its options in place.
  patchChildren(el, want.children, svg);
  const input = el as HTMLInputElement;
  if (want.value !== undefined && input.value !== want.value) input.value = want.value;
  if (want.checked !== undefined && input.checked !== want.checked) input.checked = want.checked;
}
