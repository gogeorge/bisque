import { describe, expect, it } from "vitest";
import { contract } from "../../../examples/4caster-fixture/src";
import {
  buildReference,
  checkHookValue,
  checkLayout,
  canAct,
  canRead,
  canWorkspace,
  contractDiff,
  contractHash,
  breakingChanges,
  defineBisque,
  ref,
  sharedFieldKeys,
  toManifest,
  z,
} from "../src";

const m = toManifest(contract);

describe("manifest", () => {
  it("publishes refs, types and labels, but no functions", () => {
    expect(m.resources.order_lines.fields.product_id).toMatchObject({ type: "string", ref: "products" });
    expect(m.resources.order_lines.fields.delivery_date.type).toBe("date");
    expect(m.resources.campaigns.fields.type).toMatchObject({ type: "enum", enum: ["discount", "bundle", "marketing", "other"] });
    expect(m.resources.products.fields.brand.nullable).toBe(true);
    expect(m.resources.sales.derived).toBe(true);
    expect(m.resources.sales.fields.value_ron.label).toBe("sales value (RON)");
    expect(JSON.stringify(m)).not.toMatch(/function|=>/);
  });

  it("shares only the fields the host marks", () => {
    expect(sharedFieldKeys(m)).toEqual(["key_accounts.name"]);
    const all = toManifest(defineBisque({ app: "x", resources: { a: { fields: { id: z.string(), code: z.string(), name: z.string(), b_id: ref("a") }, values: "share" } } }));
    expect(all.resources.a.share).toEqual(["code", "name"]);
  });

  it("hashes stably", async () => {
    expect(await contractHash(m)).toBe(await contractHash(toManifest(contract)));
    expect(await contractHash(m)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects refs to undeclared resources and reserved automation fields", () => {
    expect(() => defineBisque({ app: "x", resources: { a: { fields: { b_id: ref("nope") } } } })).toThrow(/undeclared resource/);
    expect(() => defineBisque({ app: "x", resources: {}, intents: { "a.b": { args: z.object({}), policy: "silent", schedule: "daily" as never } } })).toThrow(/automations/);
  });
});

describe("permissions", () => {
  const strict = toManifest(
    defineBisque({
      app: "x",
      resources: { a: { fields: { id: z.string() } }, secret: { fields: { id: z.string() }, read: ["admin"] } },
      intents: { "a.do": { args: z.object({}), policy: "confirm", roles: ["admin"] } },
    }),
  );
  it("applies per-resource and per-intent role predicates", () => {
    expect(canRead(strict, "member", "a")).toBe(true);
    expect(canRead(strict, "member", "secret")).toBe(false);
    expect(canRead(strict, "admin", "secret")).toBe(true);
    expect(canAct(strict, "member", "a.do")).toBe(false);
    expect(canWorkspace(strict, "member")).toBe(false);
    expect(canWorkspace(strict, "admin")).toBe(true);
  });
});

describe("reference", () => {
  it("lists schema, glossary and slots, and is deterministic", () => {
    const text = buildReference(m);
    expect(text).toContain("resource sales (derived): order_lines valued at the price in force on the delivery date");
    expect(text).toContain("product_id: -> products");
    expect(text).toContain("glossary: sales =");
    expect(text).toContain("slot month.below-table: accepts spec|code, wide, context: month");
    expect(text).toContain("intent campaign.draft [confirm, batch ≤ 20]");
    expect(buildReference(toManifest(contract))).toBe(text);
  });
});

describe("contract diff", () => {
  it("detects renames with renamedFrom, removals and new shares", () => {
    const next = toManifest(
      defineBisque({
        ...contract,
        version: "1.5.0",
        resources: {
          ...contract.resources,
          order_lines: {
            ...contract.resources.order_lines,
            fields: (() => {
              const { qty_pieces, ...rest } = contract.resources.order_lines.fields;
              return { ...rest, quantity: z.number().meta({ renamedFrom: "qty_pieces" }) };
            })(),
          },
          products: { ...contract.resources.products, fields: (({ brand, ...rest }) => rest)(contract.resources.products.fields), values: { name: "share" } },
        },
      }),
    );
    const d = contractDiff(m, next);
    expect(d.renames).toEqual({ order_lines: { qty_pieces: "quantity" } });
    expect(d.changes).toContainEqual({ kind: "field.removed", resource: "products", field: "brand" });
    expect(d.changes).toContainEqual({ kind: "share.added", resource: "products", field: "name" });
    expect(breakingChanges(d).map((c) => c.kind)).toEqual(["field.removed"]);
  });

  it("checks hook values and layout arrangements the host draws from code", () => {
    const c = toManifest(
      defineBisque({
        app: "h",
        resources: { items: { fields: { id: z.string(), n: z.number() } } },
        intents: {},
        slots: { main: { accepts: ["spec"] } },
        extensionPoints: {
          "items.note": { row: "items", returns: "number | string", label: "Note", fields: { n: "number" } },
          "items.tone": { row: "items", returns: "tone: ok | warn | bad" },
        },
        layouts: { home: { label: "Home", sections: { a: { label: "A", required: true }, b: { label: "B" }, c: { label: "C" } } } },
      }),
    );
    expect(checkHookValue(c, "items.note", 3)).toBe(3);
    expect(checkHookValue(c, "items.note", "x".repeat(500))).toHaveLength(120);
    expect(checkHookValue(c, "items.note", { html: "<b>" })).toBeNull();
    expect(checkHookValue(c, "items.note", Number.NaN)).toBeNull();
    expect(checkHookValue(c, "items.tone", "warn")).toBe("warn");
    expect(checkHookValue(c, "items.tone", "purple")).toBeNull();
    expect(checkHookValue(c, "nope", 1)).toBeNull();
    expect(checkLayout(c, "home", { order: ["c", "zz", "c"], hidden: ["a", "b"], labels: { c: " Later ", b: "<i>" } })).toEqual({
      order: ["c", "a", "b"],
      hidden: ["b"],
      labels: { c: "Later" },
    });
    expect(checkLayout(c, "other", {})).toBeNull();
    expect(buildReference(c)).toContain("layout home (Home)");
    expect(() => defineBisque({ app: "h", resources: {}, intents: {}, slots: {}, layouts: { x: { sections: { only: { label: "One" } } } } })).toThrow();
  });
});
