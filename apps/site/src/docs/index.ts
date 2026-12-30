import { Marked } from "marked";
import { ENV, PRODUCT, pkg } from "@bisquejs/core";
import automations from "./automations.md?raw";
import contract from "./contract.md?raw";
import dashboard from "./dashboard.md?raw";
import firstContract from "./first-contract.md?raw";
import operations from "./operations.md?raw";
import overview from "./overview.md?raw";
import quickstart from "./quickstart.md?raw";
import react from "./react.md?raw";
import review from "./review.md?raw";
import security from "./security.md?raw";
import themes from "./themes.md?raw";
import tokens from "./tokens.md?raw";

/** Every use of the product's names goes through these, so a rename stays mechanical (D5). */
const NAMES: Record<string, string> = {
  name: PRODUCT.name,
  scope: PRODUCT.scope,
  cli: PRODUCT.cli,
  env: PRODUCT.envPrefix,
  config: PRODUCT.configFile,
  reviewFile: PRODUCT.reviewFile,
  lockFile: PRODUCT.lockFile,
  conductorUrl: PRODUCT.conductorUrl,
  secretKey: ENV.secretKey,
  publishableKey: ENV.publishableKey,
};

export const fillNames = (source: string) =>
  // `{{scope}}/react` is one package: the scope and the name prefix together (D5).
  source.replace(/\{\{scope\}\}\//g, pkg("")).replace(/\{\{(\w+)\}\}/g, (all, key: string) => {
    if (!(key in NAMES)) throw new Error(`unknown name in docs: ${all}`);
    return NAMES[key];
  });

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export const headingId = (text: string) =>
  text
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

export type DocPage = { slug: string; path: string; title: string; html: string; headings: { id: string; text: string }[] };

export function renderDoc(slug: string, source: string): DocPage {
  const headings: DocPage["headings"] = [];
  let title = slug;
  const marked = new Marked({
    gfm: true,
    renderer: {
      heading({ tokens, depth, text }) {
        const inner = this.parser.parseInline(tokens);
        const plain = text.replace(/`/g, "");
        if (depth === 1) {
          title = plain;
          return `<h1>${inner}</h1>\n`;
        }
        const id = headingId(plain);
        if (depth === 2) headings.push({ id, text: plain });
        return `<h${depth} id="${id}">${inner}</h${depth}>\n`;
      },
      code({ text, lang }) {
        const label = lang && lang !== "text" ? `<span class="code-lang">${escapeHtml(lang)}</span>` : "";
        return `<div class="code">${label}<button type="button" class="copy" data-copy>Copy</button><pre tabindex="0"><code>${escapeHtml(text)}</code></pre></div>\n`;
      },
    },
  });
  // Tables are wrapped so a wide one scrolls by itself on a phone.
  const html = (marked.parse(fillNames(source), { async: false }) as string).replace(/<table>/g, '<div class="table-scroll"><table>').replace(/<\/table>/g, "</table></div>");
  return { slug, path: slug ? `/docs/${slug}` : "/docs", title, html, headings };
}

const SOURCES: { title: string; pages: [string, string][] }[] = [
  {
    title: "Start",
    pages: [
      ["", overview],
      ["first-contract", firstContract],
      ["quickstart", quickstart],
    ],
  },
  {
    title: "Build",
    pages: [
      ["contract", contract],
      ["tokens", tokens],
      ["react", react],
      ["automations", automations],
      ["themes", themes],
      ["review", review],
    ],
  },
  {
    title: "Run",
    pages: [
      ["dashboard", dashboard],
      ["security", security],
      ["operations", operations],
    ],
  },
];

export const DOC_GROUPS = SOURCES.map((g) => ({ title: g.title, pages: g.pages.map(([slug, source]) => renderDoc(slug, source)) }));
export const DOC_PAGES = DOC_GROUPS.flatMap((g) => g.pages);
export const findDoc = (slug: string) => DOC_PAGES.find((p) => p.slug === slug);
