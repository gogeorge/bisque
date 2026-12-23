import { describe, expect, it } from "vitest";
import { breakingChanges, buildReference, contractDiff, contractHash, defineBisque, toManifest, z, type ContractInput } from "@bisquejs/contract";
import { financeContract } from "../../../examples/finance-fixture/src";
import { applySurface, canPatch, describePatchDraft, evalCell, migratePatchDraft, validatePatchDraft, type PatchDraft } from "../src";

const input = {
  ...(financeContract as unknown as ContractInput),
  surfaces: {
    "nav.main": {
      label: "in the main menu",
      items: { home: { label: "Home", required: true }, invoices: { label: { en: "Invoices" } }, bills: { label: "Bills" }, history: { label: "History" } },
    },
    "cards.home": { items: { cash: { label: "Cash" }, due: { label: "Due" } }, allow: ["reorder"] },
  },
  extensionPoints: {
    "invoices.extra": { row: "invoices", returns: "number", label: "in the invoice list" },
    "invoices.label": { row: "invoices", returns: "text" },
    "invoices.tone": { row: "invoices", returns: "tone" },
    "old.point": { row: "InvoiceRow", returns: "number | string" },
  },
} satisfies ContractInput;
const m = toManifest(defineBisque(input));
const member = { role: "member" };

const change = (c: PatchDraft["change"], slot = "nav.main") => ({ kind: "patch", title: { en: "Tidy menu" }, change: c, placement: { slot } });
const cell = (c: unknown, slot: string) => ({ kind: "patch", title: { en: "Still to pay" }, cell: c, placement: { slot } }) as unknown as PatchDraft;
const codes = (d: unknown) => validatePatchDraft(d, m, member).problems.map((p) => p.code);
const messages = (d: unknown) =>
  validatePatchDraft(d, m, member)
    .problems.map((p) => p.message)
    .join("\n");

describe("contract surfaces and extension points", () => {
  it("leaves the hash of a contract that declares none alone", async () => {
    const plain = toManifest(financeContract);
    expect(plain).not.toHaveProperty("surfaces");
    expect(canPatch(plain)).toBe(false);
    expect(await contractHash(toManifest(defineBisque({ ...(financeContract as unknown as ContractInput), surfaces: {} })))).toBe(await contractHash(plain));
  });

  it("refuses unusable declarations", () => {
    const bad = (over: Partial<ContractInput>) => () => defineBisque({ ...input, ...over } as ContractInput);
    expect(bad({ surfaces: { "nav.primary": input.surfaces["nav.main"] } })).toThrow(/slot and a surface/);
    expect(bad({ surfaces: { x: { items: {} } } })).toThrow(/at least one item/);
    expect(bad({ surfaces: { x: { items: { a: { label: "A" } }, allow: ["delete" as never] } } })).toThrow(/allow lists/);
    expect(bad({ extensionPoints: { x: { row: "invocies", returns: "number" } } })).toThrow(/row must name a resource/);
  });

  it("tells the model what may change, and leaves out points nobody can fill", () => {
    const text = buildReference(m);
    expect(text).toContain(
      'surface nav.main: users may hide, rename, reorder (in the main menu); items in order: home "Home" (always shown), invoices "Invoices", bills "Bills", history "History"',
    );
    expect(text).toContain("extension point invoices.extra: one number for each invoices row (in the invoice list)");
    expect(text).not.toContain("old.point");
  });

  it("calls narrowing a surface a breaking change, and adding one not", () => {
    const { history: _, ...items } = input.surfaces["nav.main"].items;
    const next = toManifest(defineBisque({ ...input, surfaces: { ...input.surfaces, "nav.main": { ...input.surfaces["nav.main"], items, allow: ["hide"] } } } as ContractInput));
    expect(breakingChanges(contractDiff(m, next)).map((c) => c.kind)).toEqual(["surface.narrowed", "surface.narrowed", "surface.narrowed"]);
    expect(breakingChanges(contractDiff(toManifest(financeContract), m))).toEqual([]);
  });
});

describe("surface changes", () => {
  it("takes what the surface allows and refuses the rest", () => {
    expect(codes(change({ hide: ["history"], rename: { bills: { en: "Payables" } }, order: ["bills", "home"] }))).toEqual([]);
    expect(messages(change({ hide: ["home"] }))).toMatch(/always shown/);
    expect(messages(change({ hide: ["settings"] }))).toMatch(/not an item here/);
    expect(messages(change({ hide: ["constructor"] }))).toMatch(/not an item here/);
    expect(messages(change({ hide: ["cash"] }, "cards.home"))).toMatch(/does not let users hide/);
    expect(messages(change({}))).toMatch(/hides, shows/);
    expect(messages(change({ hide: ["bills"], show: ["bills"] }))).toMatch(/both hidden and shown/);
    expect(codes(change({ rename: { bills: { en: "<b>Bills</b>" } } }))).toContain("unsafe_text");
    expect(codes(change({ hide: ["history"] }, "nav.primary"))).toEqual(["unknown_slot"]);
    expect(codes(change({ hide: ["history"] }, "invoices.extra"))).toContain("schema");
  });

  it("applies patches in order, and keeps a required item whatever is stored", () => {
    const s = m.surfaces!["nav.main"];
    const got = applySurface(
      s,
      [
        { hide: ["history", "bills", "home"], order: ["bills"] },
        { show: ["bills"], rename: { bills: { en: "Payables" } } },
      ],
      "en",
      "en",
    );
    expect(got.map((i) => [i.id, i.label, i.hidden])).toEqual([
      ["bills", "Payables", false],
      ["home", "Home", false],
      ["invoices", "Invoices", false],
      ["history", "History", true],
    ]);
    expect(got[0].original).toBe("Bills");
  });

  it("describes itself, and says hiding is not access control", () => {
    const d = describePatchDraft(change({ hide: ["history"], rename: { bills: { en: "Payables" } } }) as PatchDraft, m);
    expect(d.lines).toEqual(["Hides “History”.", "Renames “Bills” to “Payables”.", "Hiding only tidies the list. It does not take away access."]);
    expect(d.placed).toBe("in the main menu");
  });
});

describe("extension cells", () => {
  const row = { id: "1", amount: 100, paid_amount: 40, due_on: "2026-05-01", status: "sent" };
  const opts = { today: "2026-06-10", locale: "en", fallback: "en" };
  const late = [
    ["due_on", "<", { today: 0 }],
    ["status", "=", "sent"],
  ];

  it("computes a number, a label and a tone per row", () => {
    const n = cell({ value: { sub: [{ col: "amount" }, { col: "paid_amount" }] }, format: "money" }, "invoices.extra");
    const l = cell({ cases: [{ when: late, then: { en: "Late" } }], else: { en: "Fine" } }, "invoices.label");
    const t = cell({ tones: [{ when: late, tone: "bad" }] }, "invoices.tone");
    for (const d of [n, l, t]) expect(validatePatchDraft(d, m, member).problems).toEqual([]);
    expect(evalCell(n.cell!, row, opts)).toBe(60);
    expect(evalCell(n.cell!, { ...row, paid_amount: null }, opts)).toBeNull();
    expect(evalCell(l.cell!, row, opts)).toBe("Late");
    expect(evalCell(l.cell!, { ...row, status: "paid" }, opts)).toBe("Fine");
    expect(evalCell(t.cell!, row, opts)).toBe("bad");
    expect(evalCell(t.cell!, { ...row, status: "paid" }, opts)).toBeNull();
    expect(describePatchDraft(t, m).lines).toEqual(["Marks the row as bad (red) when due date is below today and status is sent."]);
  });

  it("refuses the wrong kind, unknown fields, and points that are not offered", () => {
    expect(messages(cell({ value: 1 }, "invoices.tone"))).toMatch(/takes \{ "tones"/);
    expect(codes(cell({ value: { col: "profit" } }, "invoices.extra"))).toEqual(["encode"]);
    expect(codes(cell({ value: { col: "status" } }, "invoices.extra"))).toEqual(["type"]);
    expect(codes(cell({ value: 1 }, "old.point"))).toEqual(["unknown_slot"]);
  });

  it("never shows one record's value of an aggregate-only field, nor rows the role cannot read", () => {
    const guarded = toManifest(
      defineBisque({
        app: "hr",
        resources: { people: { fields: { id: z.string(), salary: z.number() }, disclose: { salary: "aggregate" }, read: ["admin"] } },
        extensionPoints: { "people.tone": { row: "people", returns: "tone" } },
      }),
    );
    const d = cell({ tones: [{ when: [{ any: [["salary", ">", 1000]] }], tone: "good" }] }, "people.tone");
    expect(validatePatchDraft(d, guarded, { role: "admin" }).problems.map((p) => p.code)).toEqual(["aggregate_only"]);
    expect(validatePatchDraft(d, guarded, member).problems.map((p) => p.code)).toContain("role_denied");
  });

  it("follows renamed fields", () => {
    const d = cell({ cases: [{ when: [{ all: [["due_on", "<", { today: 0 }]] }], then: { en: "Late" } }] }, "invoices.label");
    expect(JSON.stringify(migratePatchDraft(d, m, { invoices: { due_on: "deadline" } }).cell)).toContain('["deadline","<",{"today":0}]');
    const f = cell({ value: { add: [{ daysSince: "due_on" }, { col: "amount" }] } }, "invoices.extra");
    expect(migratePatchDraft(f, m, { invoices: { due_on: "deadline", amount: "total" } }).cell).toEqual({ value: { add: [{ daysSince: "deadline" }, { col: "total" }] } });
  });
});
