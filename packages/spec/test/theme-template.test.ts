import { describe, expect, it } from "vitest";
import { defineBisque, toManifest, z } from "@bisquejs/contract";
import { contract, expiringDraft, sankeyDraft } from "../../../examples/4caster-fixture/src";
import { describeTheme, fromTemplate, mergeTheme, templateDisclosure, toTemplate, validateDraft, validateThemeTokens, type Draft, type Spec } from "../src";

const m = toManifest(contract);

describe("theme proposals", () => {
  it("accepts declared, well-typed tokens from an admin", () => {
    const v = validateThemeTokens({ accent: "#0f5c8a", radius: "6px", font: "mono" }, m, { role: "admin" });
    expect(v.ok).toBe(true);
    expect(v.tokens).toEqual({ accent: "#0f5c8a", radius: "6px", font: "mono" });
  });

  it("rejects unknown tokens, CSS text and wrong options with structured problems", () => {
    const v = validateThemeTokens({ accent: "url(https://x.example/?d=1)", glow: "#fff", font: "comic" }, m, { role: "admin" });
    expect(v.ok).toBe(false);
    expect(v.problems.map((p) => p.path).sort()).toEqual(["tokens.accent", "tokens.font", "tokens.glow"]);
    expect(v.tokens).toEqual({});
  });

  it("refuses a member: the theme is a workspace decision", () => {
    const v = validateThemeTokens({ accent: "#0f5c8a" }, m, { role: "member" });
    expect(v.problems).toContainEqual(expect.objectContaining({ code: "role_denied" }));
  });

  it("refuses everything when the host declares no tokens", () => {
    const bare = toManifest(defineBisque({ app: "x", resources: { a: { fields: { id: z.string() } } } }));
    expect(validateThemeTokens({ accent: "#fff" }, bare, { role: "owner" }).problems[0].code).toBe("deferred");
  });

  it("describes changes from code and merges over current values", () => {
    const next = mergeTheme({ accent: "#2f6fdb", font: "sans" }, { accent: "#0f5c8a", bogus: "x" }, m);
    expect(next).toEqual({ accent: "#0f5c8a", font: "sans" });
    expect(describeTheme({ accent: "#2f6fdb", font: "sans" }, next, m)).toEqual(["Accent: #2f6fdb → #0f5c8a"]);
  });

  it("uses token labels from the contract and lists tokens in the reference", async () => {
    const c = defineBisque({ app: "x", resources: { a: { fields: { id: z.string() } } }, theme: { brand: { type: "color", label: "brand colour" }, ground: ["ivory", "white"] } });
    const mm = toManifest(c);
    expect(mm.theme).toEqual({ brand: "color", ground: ["ivory", "white"] });
    expect(describeTheme({}, { brand: "#112233" }, mm)).toEqual(["Brand colour: default → #112233"]);
    const { buildReference } = await import("@bisquejs/contract");
    expect(buildReference(mm)).toContain("theme brand: color (#rrggbb) (brand colour)");
    expect(buildReference(mm)).toContain("theme ground: enum(ivory|white)");
  });

  it("keeps the manifest of a contract without theme labels unchanged", () => {
    expect("themeMeta" in m).toBe(false);
  });

  it("rejects bad theme declarations at define time", () => {
    expect(() => defineBisque({ app: "x", resources: {}, theme: { "font-size": "length" } })).toThrow(/camelCase/);
  });
});

describe("templates", () => {
  it("round-trips a draft and strips everything tenant-specific", () => {
    const t = toTemplate(sankeyDraft as unknown as Draft, m);
    expect(Object.keys(t).sort()).toEqual(["app", "contractVersion", "draft", "format", "kind"]);
    const back = fromTemplate(JSON.parse(JSON.stringify(t)), m, { role: "member" });
    expect(back.ok).toBe(true);
    expect(back.draft).toEqual(validateDraft(sankeyDraft, m, { role: "member" }).draft);
  });

  it("refuses a template for another app, or one that no longer validates", () => {
    const t = toTemplate(sankeyDraft as unknown as Draft, m);
    expect(fromTemplate({ ...t, app: "other" }, m, { role: "member" }).problems[0].message).toMatch(/for other/);
    const broken = structuredClone(t);
    ((broken.draft as Draft).body as Spec).data.scan = "nope";
    expect(fromTemplate(broken, m, { role: "member" }).ok).toBe(false);
  });

  it("carries code artifacts: the source is disclosed, and the installer's host validates it", () => {
    const code = {
      kind: "code" as const,
      title: { en: "Odd view" },
      source: "bisque.app({ view: () => h('p', null, \"Metro only\") });",
      manifest: { reads: [], acts: [] },
      placement: { slot: "@addon", label: { en: "Odd" } },
    };
    const disc = templateDisclosure(code);
    expect(disc.values).toEqual(["p", "Metro only"]);
    expect(disc.code).toEqual({ chars: code.source.length, lines: 1 });
    const back = fromTemplate(JSON.parse(JSON.stringify(toTemplate(code, m))), m, { role: "member" });
    expect(back.draft ?? back.problems).toBeDefined();
    expect(back.migrated).toBe(false);
  });

  it("lists every title, label and filter value an author would publish", () => {
    const d = structuredClone(sankeyDraft) as unknown as Draft;
    (d.body as Spec).data.where = [...((d.body as Spec).data.where ?? []), ["key_accounts.name", "match", ["Metro", "TABAC"]]];
    const disc = templateDisclosure(d);
    expect(disc.text).toContain("Sales flow: key account → product");
    expect(disc.values).toEqual(["Metro", "TABAC"]);
    const action = templateDisclosure(expiringDraft as unknown as Draft);
    expect(action.text.length).toBeGreaterThan(0);
  });
});
