import { describe, expect, it } from "vitest";
import { defineBisque, toManifest, z } from "@bisquejs/contract";
import { CodeDiagnosticsSchema, describeCodeDraft, validateCodeDraft, type CodeDraft } from "../src";

const base = {
  app: "t",
  resources: { items: { fields: { id: z.string(), n: z.number() } }, secrets: { fields: { id: z.string() }, read: ["owner"] } },
  intents: { "item.bump": { args: z.object({ id: z.string() }), policy: "confirm" as const, label: "Bump item" } },
  slots: { main: { accepts: ["spec", "code"] as ("spec" | "code")[] }, side: { accepts: ["spec"] as "spec"[] }, nav: { accepts: ["page", "code"] as ("page" | "code")[] } },
};
const on = toManifest(defineBisque({ ...base, turbo: { roles: ["member", "owner"] } }));
const off = toManifest(defineBisque(base));
const draft = (x: Partial<CodeDraft> = {}): CodeDraft => ({
  kind: "code",
  title: { en: "Items" },
  source: "bisque.app({ view: () => h('p', null, 'x') });",
  manifest: { reads: ["items"], acts: ["item.bump"] },
  placement: { slot: "main" },
  ...x,
});

describe("code drafts (Bisque Turbo)", () => {
  it("passes when the contract turns turbo on and the role, slot, reads and acts fit", () => {
    expect(validateCodeDraft(draft(), on, { role: "member" })).toMatchObject({ ok: true, problems: [] });
  });

  it("refuses code where turbo is off, for other roles, in slots that take no code, and pages without a label", () => {
    expect(validateCodeDraft(draft(), off, { role: "member" }).problems.map((p) => p.message)).toContain("this app does not take code artifacts");
    expect(validateCodeDraft(draft(), on, { role: "viewer" }).problems[0].code).toBe("role_denied");
    expect(validateCodeDraft(draft({ placement: { slot: "side" } }), on, { role: "member" }).problems[0].message).toMatch(/does not accept code/);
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
});
