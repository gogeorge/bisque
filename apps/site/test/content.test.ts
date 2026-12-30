import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS } from "@bisquejs/conductor";
import { toManifest } from "@bisquejs/contract";
import { pkg } from "@bisquejs/core";
import { describeDraft, type Draft, type Spec, validateDraft } from "@bisquejs/spec";
import { memoryExecutor } from "@bisquejs/ir";
import { SAMPLE_MONTH, SAMPLE_PROMPTS, sampleContract, sampleStore } from "../src/demo/sample";
import { DOC_PAGES, findDoc, fillNames } from "../src/docs";
import { SETUP_STEPS } from "../src/steps";
import quickstart from "../src/docs/quickstart.md?raw";
import firstContract from "../src/docs/first-contract.md?raw";
import contractDoc from "../src/docs/contract.md?raw";
import tokens from "../src/docs/tokens.md?raw";
import react from "../src/docs/react.md?raw";
import operations from "../src/docs/operations.md?raw";

const manifest = toManifest(sampleContract);

describe("homepage demo", () => {
  it.each(SAMPLE_PROMPTS.map((p) => [p.id, p] as const))("%s passes the host's validator, runs and has rows", async (_, p) => {
    const v = validateDraft(p.draft as unknown as Draft, manifest, { role: "member" });
    expect(v.problems).toEqual([]);
    if (!v.draft) throw new Error("no draft");
    const store = sampleStore();
    const r = await memoryExecutor(() => store).run((v.draft.body as Spec).data, { manifest, params: { month: SAMPLE_MONTH }, today: "2026-10-15" });
    expect(r.rows.length).toBeGreaterThan(0);
    expect(describeDraft(v.draft, manifest, { locale: "en" }).lines.length).toBeGreaterThan(0);
  });
});

/** `/docs/x#y` and `/signup` links in the rendered pages. */
const internalLinks = (html: string) => [...html.matchAll(/href="(\/[^"]*)"/g)].map((m) => m[1]);

function assertTarget(link: string) {
  const [path, anchor] = link.split("#");
  // /demo/ is the hosted demo, which the site build adds from examples/demo (build:hosted).
  if (!path.startsWith("/docs")) return expect(["/signup", "/login", "/dashboard", "/playground", "/demo/"]).toContain(path);
  const page = findDoc(path === "/docs" ? "" : path.slice("/docs/".length));
  expect(page, `no page for ${link}`).toBeDefined();
  if (anchor) expect(page?.html, `no section for ${link}`).toContain(`id="${anchor}"`);
}

describe("docs", () => {
  it("gives every page a title and no unfilled names", () => {
    expect(DOC_PAGES.length).toBeGreaterThanOrEqual(8);
    for (const p of DOC_PAGES) {
      expect(p.html).toContain("<h1>");
      expect(p.html).not.toMatch(/\{\{\w+\}\}/);
    }
  });

  it("refuses a name it doesn't know", () => {
    expect(() => fillNames("{{nope}}")).toThrow(/unknown name/);
  });

  it("has no broken internal links", () => {
    for (const p of DOC_PAGES) for (const link of internalLinks(p.html)) assertTarget(link);
  });

  it("has a section for every step of the dashboard's checklist", () => {
    for (const s of SETUP_STEPS) assertTarget(s.doc);
  });

  it("states the conductor's real default limits", () => {
    const page = findDoc("operations")?.html ?? "";
    expect(page).toContain(`<td>${DEFAULT_LIMITS.userPerMinute}</td>`);
    expect(page).toContain(`<td>${DEFAULT_LIMITS.tenantPerMinute}</td>`);
    expect(page).toContain(`<td>${DEFAULT_LIMITS.tenantTokensPerDay.toLocaleString("en-US")}</td>`);
  });

  it("only imports names the packages really export", async () => {
    const sources = [firstContract, quickstart, contractDoc, tokens, react, operations].map(fillNames).join("\n");
    const imports = [...sources.matchAll(/import \{([^}]+)\} from "([^"]+)"/g)].filter((m) => m[2].startsWith(pkg("")));
    expect(imports.length).toBeGreaterThan(4);
    for (const [, names, from] of imports) {
      const mod = (await import(/* @vite-ignore */ from)) as Record<string, unknown>;
      for (const name of names.split(",").map((n) => n.trim())) expect(mod[name], `${name} from ${from}`).toBeDefined();
    }
  });
});
