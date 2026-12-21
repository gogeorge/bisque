import { describe, expect, it } from "vitest";
import { defineBisque, FEATURE_IDS, FEATURES, toManifest, z } from "@bisquejs/contract";
import { ADDON_SLOT, CodeDiagnosticsSchema, codeFeatures, codeGuide, describeCodeDraft, isAddon, TURBO_GUIDE, validateCodeDraft, type CodeDraft } from "../src";

const base = {
  app: "t",
  resources: { items: { fields: { id: z.string(), n: z.number() } }, secrets: { fields: { id: z.string() }, read: ["owner"] } },
  intents: { "item.bump": { args: z.object({ id: z.string() }), policy: "confirm" as const, label: "Bump item" } },
  slots: { main: { accepts: ["spec", "code"] as ("spec" | "code")[] }, side: { accepts: ["spec"] as "spec"[] }, nav: { accepts: ["page", "code"] as ("page" | "code")[] } },
};
const on = toManifest(defineBisque(base));
const off = toManifest(defineBisque({ ...base, turbo: false }));
const draft = (x: Partial<CodeDraft> = {}): CodeDraft => ({
  kind: "code",
  title: { en: "Items" },
  source: "bisque.app({ view: () => h('p', null, 'x') });",
  manifest: { reads: ["items"], acts: ["item.bump"] },
  placement: { slot: "main" },
  ...x,
});

describe("code drafts (Bisque Turbo)", () => {
  it("passes in any app that has not turned turbo off, when the slot, reads and acts fit", () => {
    expect(validateCodeDraft(draft(), on, { role: "member" })).toMatchObject({ ok: true, problems: [] });
  });

  it("refuses code where the app turned turbo off, and pages without a label; any role and any view slot may have code", () => {
    expect(validateCodeDraft(draft(), off, { role: "member" }).problems.map((p) => p.message)).toContain("this app does not take code artifacts");
    expect(validateCodeDraft(draft({ manifest: { reads: ["items"], acts: [] } }), on, { role: "viewer" }).ok).toBe(true);
    expect(validateCodeDraft(draft({ placement: { slot: "side" } }), on, { role: "member" }).ok).toBe(true);
    expect(validateCodeDraft(draft({ placement: { slot: "nav" } }), on, { role: "member" }).problems[0].path).toBe("placement.label");
    expect(validateCodeDraft(draft({ placement: { slot: "nav", label: { en: "Items" } } }), on, { role: "member" }).ok).toBe(true);
  });

  it("checks declared reads and acts against the contract and the role", () => {
    const v = validateCodeDraft(draft({ manifest: { reads: ["items", "secrets", "nope"], acts: ["item.delete"] } }), on, { role: "member" });
    expect(v.problems.map((p) => p.code)).toEqual(["role_denied", "unknown_resource", "unknown_intent"]);
  });

  it("keeps titles free of markup and requires a bisque.app call", () => {
    expect(validateCodeDraft(draft({ title: { en: "<img src=x>" } }), on, { role: "member" }).problems[0].code).toBe("unsafe_text");
    expect(validateCodeDraft(draft({ source: "h('p')" }), on, { role: "member" }).problems[0].path).toBe("source");
  });

  it("describes what the code may reach, in the host's words", () => {
    const d = describeCodeDraft(draft(), on);
    expect(d.lines[0]).toBe("Custom code (Bisque Turbo), 1 line.");
    expect(d.reads).toEqual(["items"]);
    expect(d.changes).toEqual(["Bump item (asks you first)"]);
  });

  it("lets only compile errors carry a message in diagnostics", () => {
    const ok = { kind: "code", proposal: "p_1", error: { phase: "compile", name: "SyntaxError", line: 2, message: "unexpected token" }, rows: "0", nodes: "0" };
    expect(CodeDiagnosticsSchema.safeParse(ok).success).toBe(true);
    expect(CodeDiagnosticsSchema.safeParse({ ...ok, error: { ...ok.error, phase: "load" } }).success).toBe(false);
  });

  it("checks what code provides against the contract: hooks, layouts, context, files and exports", () => {
    const m = toManifest(
      defineBisque({
        ...base,
        context: { month: { type: z.string(), pages: ["*"], label: "Month" } },
        extensionPoints: { "items.flag": { row: "items", returns: "string", label: "Item flag", fields: { n: "number" } } },
        layouts: { home: { label: "Home", sections: { a: { label: "A", required: true }, b: { label: "B" } } } },
      }),
    );
    const provides = { hooks: ["items.flag"], layouts: ["home"], context: ["month"], files: true, exports: ["download", "print"] as ("download" | "print")[] };
    const good = draft({ manifest: { reads: ["items"], acts: [], provides } });
    expect(validateCodeDraft(good, m, { role: "member" })).toMatchObject({ ok: true });
    const bad = validateCodeDraft(draft({ manifest: { reads: ["items"], acts: [], provides: { hooks: ["nope"], layouts: ["side"], context: ["year"] } } }), m, { role: "member" });
    expect(bad.problems.map((p) => p.code)).toEqual(["unknown_hook", "unknown_layout", "context"]);
    const d = describeCodeDraft(good, m, { locale: "en" });
    expect(d.provides).toEqual([
      "Adds to the app's own screen: Item flag",
      "Rearranges: Home (sections the app requires stay)",
      "Can set Month for the views around it, when you click",
      "Can read a file you choose; it stays in this browser",
      "Can download, print what it shows, when you click",
    ]);
    expect(d.memory).toMatch(/64 KB/);
  });

  it("places add-ons across the app with a label; they must do something besides sit there", () => {
    const m = toManifest(defineBisque({ ...base, extensionPoints: { "items.flag": { row: "items", returns: "low|high" } } }));
    const addon = draft({
      source: "bisque.app({ hooks: { 'items.flag': { value: (r) => (r.n > 2 ? 'high' : 'low') } } });",
      manifest: { reads: [], acts: [], provides: { hooks: ["items.flag"] } },
      placement: { slot: ADDON_SLOT, label: { en: "Flags" } },
    });
    expect(isAddon(addon)).toBe(true);
    expect(validateCodeDraft(addon, m, { role: "member" })).toMatchObject({ ok: true });
    expect(describeCodeDraft(addon, m, { locale: "en" }).placed).toBe('as an add-on "Flags" that works across the app');
    expect(validateCodeDraft({ ...addon, placement: { slot: ADDON_SLOT } }, m, { role: "member" }).problems[0].message).toBe("an add-on needs a label in en");
    const idle = { ...addon, source: "bisque.app({ state: {} });", manifest: { reads: [], acts: [] } };
    expect(validateCodeDraft(idle, m, { role: "member" }).problems.map((p) => p.path)).toContain("manifest.provides");
    expect(TURBO_GUIDE).toContain('"slot": "@addon"');
    expect(TURBO_GUIDE).toContain("bisque.store.get");
  });
});

describe("feature tiers in code drafts", () => {
  const remembers = draft({ source: "bisque.store.set('a', 1); bisque.every(60, () => {}); bisque.app({ view: () => h('p', null, 'x') });" });

  it("finds the features a draft uses", () => {
    expect(codeFeatures(remembers)).toEqual(["code", "memory", "timers"]);
    expect(codeFeatures(draft())).toEqual(["code"]);
  });

  it("refuses features that are off, and features behind /turbo in a chat without it", () => {
    const tiered = toManifest(defineBisque({ ...base, features: { code: "main", memory: "off" } }));
    const msgs = (v: ReturnType<typeof validateCodeDraft>) => v.problems.map((p) => p.message);
    expect(msgs(validateCodeDraft(remembers, tiered, { role: "member", turbo: true }))).toEqual([`${FEATURES.memory.label} is turned off in this app`]);
    expect(msgs(validateCodeDraft(remembers, tiered, { role: "member", turbo: false }))).toEqual([
      `${FEATURES.memory.label} is turned off in this app`,
      `${FEATURES.timers.label} needs /turbo in this chat`,
    ]);
    // Code itself is main there: a plain view passes without /turbo.
    expect(validateCodeDraft(draft(), tiered, { role: "member", turbo: false }).ok).toBe(true);
    // A saved artifact (turbo left out) runs wherever its features are not off.
    expect(msgs(validateCodeDraft(remembers, tiered, { role: "member" }))).toEqual([`${FEATURES.memory.label} is turned off in this app`]);
  });

  it("writes the guide for the features that are on, and only those", () => {
    expect(TURBO_GUIDE).toBe(codeGuide(FEATURE_IDS));
    const plain = codeGuide(["code"]);
    expect(plain).toContain("## Code format (propose_code.draft)");
    expect(plain).not.toContain("bisque.store");
    expect(plain).not.toContain("bisque.pickFile");
    expect(plain).not.toContain("@addon");
    expect(TURBO_GUIDE).toContain("bisque.store");
  });
});
