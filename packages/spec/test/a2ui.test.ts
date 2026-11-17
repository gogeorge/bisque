import { describe, expect, it } from "vitest";
import { toManifest } from "@bisque/contract";
import { memoryExecutor, type Row } from "@bisque/ir";
import { contract, DEMO_TODAY, derivedResources, expiringDraft, sankeyDraft, seedStore } from "../../../examples/4caster-fixture/src";
import { A2UI_ACTIONS, a2uiActionToCalls, evalArgs, exportA2UI, type A2UIComponent, type A2UIMessage, type Draft } from "../src";

const m = toManifest(contract);
const executor = memoryExecutor(() => seedStore({ today: DEMO_TODAY }), derivedResources);
const base = { manifest: m, locale: "en", role: "member", executor, today: DEMO_TODAY, params: { month: "2026-10-01" } };

/** RFC 6901 lookup, as a renderer would resolve a binding. */
const at = (doc: unknown, path: string) =>
  path
    .split("/")
    .slice(1)
    .map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"))
    .reduce<unknown>((x, k) => (x == null ? undefined : (x as Record<string, unknown>)[k]), doc);

/** Every id unique, every child an existing id, every binding a value in the data model. */
function wellFormed(messages: A2UIMessage[]) {
  const create = messages.find((x) => "createSurface" in x)!.createSurface as { surfaceId: string; catalogId: string; dataModel: Record<string, unknown> };
  const comps = (messages.find((x) => "updateComponents" in x)!.updateComponents as { components: A2UIComponent[] }).components;
  const ids = comps.map((c) => c.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(comps[0]).toMatchObject({ id: "root", component: "Card" });
  const paths: string[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (v && typeof v === "object") {
      if ("@path" in v) paths.push((v as { "@path": string })["@path"]);
      else Object.values(v).forEach(walk);
    }
  };
  for (const c of comps) {
    for (const ref of [c.child, ...((c.children as string[]) ?? [])].filter(Boolean)) expect(ids).toContain(ref);
    const { action, ...props } = c;
    walk(props);
    void action;
  }
  for (const p of paths) expect(at(create.dataModel, p), p).not.toBeUndefined();
  // Every component but the root is someone's child.
  const children = new Set(comps.flatMap((c) => [c.child, ...((c.children as string[]) ?? [])]).filter(Boolean));
  expect(ids.filter((id) => id !== "root" && !children.has(id))).toEqual([]);
  return { create, comps };
}

const kpi = {
  kind: "spec",
  body: {
    component: "kpi",
    title: { en: "Sales this month", ro: "Vânzări" },
    data: { scan: "sales", where: [["month", "=", { param: "month" }]], measures: [{ metric: "sales_value", as: "value" }], limit: 1 },
    params: { month: { bind: "host.context.month" } },
    encode: { value: "value", compare: { field: "month", by: "month" }, target: { value: 1_000_000 } },
  },
  manifest: { reads: ["sales"], acts: [] },
  placement: { slot: "month.below-table" },
};

describe("Bisque views as A2UI surfaces", () => {
  it("a number, with its comparison, target and the host's own description", async () => {
    const r = await exportA2UI(kpi, { ...base, artifactId: "a1" });
    if (!r.ok) throw new Error(JSON.stringify(r.problems));
    const { create } = wellFormed(r.messages);
    expect(r.messages[0]).toMatchObject({ version: "v1.0", createSurface: { surfaceId: "bisque-a1" } });
    expect(create.catalogId).toMatch(/basic\/catalog\.json$/);
    const n = create.dataModel.number as Record<string, string>;
    expect(n.value).toMatch(/^[\d,]+$/);
    expect(n.change).toMatch(/^[▲▼] \d+% vs previous month · [\d,]+ \((good|bad)\)$/);
    expect(n.target).toMatch(/% of target 1,000,000$/);
    expect(create.dataModel.about).toContain("Sales value (as the app defines it)");
  });

  it("a chart becomes a table of its data in the basic catalog, or goes to your own chart", async () => {
    const r = await exportA2UI(sankeyDraft, { ...base, artifactId: "a2", maxRows: 5 });
    if (!r.ok) throw new Error(JSON.stringify(r.problems));
    const { create, comps } = wellFormed(r.messages);
    expect(create.dataModel.columns).toEqual(["key account", "product", "value"]);
    expect((create.dataModel.rows as unknown[]).length).toBe(5);
    expect(create.dataModel.more).toMatch(/^Showing 5 of \d+ rows\.$/);
    expect(comps.some((c) => c.component === "List")).toBe(true);

    const custom = await exportA2UI(sankeyDraft, { ...base, artifactId: "a2", charts: { component: "BarChart", catalogId: "https://example.test/charts.json" } });
    if (!custom.ok) throw new Error("not ok");
    const chart = wellFormed(custom.messages).comps.find((c) => c.component === "BarChart")!;
    expect(chart).toMatchObject({ "@catalogId": "https://example.test/charts.json", data: { "@path": "/chart" } });
    expect((custom.dataModel.chart as { kind: string }).kind).toBe("sankey");
  });

  it("refuses a view the host would refuse", async () => {
    const r = await exportA2UI({ ...kpi, manifest: { reads: [], acts: [] } }, { ...base, artifactId: "a3" });
    expect(r.ok).toBe(false);
  });

  it("takes another wire format where a renderer expects one", async () => {
    const r = await exportA2UI(kpi, { ...base, artifactId: "a4", wire: { version: null, bind: (p) => ({ path: p }), props: { text: "content" } as never } });
    if (!r.ok) throw new Error("not ok");
    expect(r.messages[0]).not.toHaveProperty("version");
    expect(r.components.find((c) => c.id === "title")).toMatchObject({ content: { path: "/title" } });
  });
});

describe("presses back from A2UI", () => {
  it("become the same intent calls as in the host's own page, from the host's own rows", async () => {
    const r = await exportA2UI(expiringDraft, { ...base, artifactId: "a5" });
    if (!r.ok) throw new Error(JSON.stringify(r.problems));
    const { comps } = wellFormed(r.messages);
    const button = comps.find((c) => c.component === "Button" && c.id === "act_0")! as A2UIComponent & { action: { name: string; context: Record<string, unknown> } };
    expect(button.action).toMatchObject({ name: A2UI_ACTIONS.act, context: { artifact: "a5", inputs: { "@path": "/inputs/0" } } });
    const key = button.action.context.row as string;
    const row = r.rows.find((x) => String(x["products.id"]) === key) as Row;
    // The renderer resolves the bindings at press time; it sends values only.
    const out = a2uiActionToCalls(
      { name: A2UI_ACTIONS.act, context: { artifact: "a5", row: key, inputs: { discount: "15" } } },
      { draft: expiringDraft as unknown as Draft, artifactId: "a5", rows: r.rows, today: DEMO_TODAY },
    );
    expect(out).toEqual({
      ok: true,
      intent: "campaign.draft",
      calls: [
        evalArgs((expiringDraft as unknown as { body: { encode: { action: { args: never } } } }).body.encode.action.args, { row, inputs: { discount: 15 }, today: DEMO_TODAY }),
      ],
      acts: ["campaign.draft"],
    });
  });

  it("trust nothing the renderer sends", async () => {
    const r = await exportA2UI(expiringDraft, { ...base, artifactId: "a5" });
    if (!r.ok) throw new Error("not ok");
    const o = { draft: expiringDraft as unknown as Draft, artifactId: "a5", rows: r.rows, today: DEMO_TODAY };
    const key = String(r.rows[0]["products.id"]);
    const why = (x: ReturnType<typeof a2uiActionToCalls>) => (x.ok ? "ok" : x.problems[0].message);
    expect(why(a2uiActionToCalls({ name: A2UI_ACTIONS.act, context: { artifact: "other", row: key } }, o))).toBe("this press is for another view");
    expect(why(a2uiActionToCalls({ name: A2UI_ACTIONS.act, context: { artifact: "a5", row: "p_forged" } }, o))).toBe("that row is not in this view any more");
    expect(why(a2uiActionToCalls({ name: A2UI_ACTIONS.act, context: { artifact: "a5", row: key, inputs: { discount: 95 } } }, o))).toBe("discount is out of range");
    expect(why(a2uiActionToCalls({ name: A2UI_ACTIONS.submit, context: { artifact: "a5" } }, o))).toBe("this view is not a form");
    expect(why(a2uiActionToCalls({ name: "delete.everything", context: { artifact: "a5" } }, o))).toBe("unknown action delete.everything");
    // Extra context the view did not ask for changes nothing: arguments come from the host's row.
    const forged = a2uiActionToCalls({ name: A2UI_ACTIONS.act, context: { artifact: "a5", row: key, inputs: { discount: 10 }, productIds: ["p_99"], name: "Hacked" } }, o);
    expect(forged.ok && JSON.stringify(forged.calls)).not.toMatch(/p_99|Hacked/);
  });

  it("a form: fields from the view, choices only from what it offered", async () => {
    const form = {
      kind: "spec",
      body: {
        component: "form",
        title: { en: "Add a note", ro: "Notă" },
        data: { scan: "products", select: ["id", "name"], limit: 200 },
        encode: {
          intent: "note.add",
          label: { en: "Save", ro: "Salvează" },
          fields: [
            { name: "product", label: { en: "Product", ro: "Produs" }, type: "select", options: { value: "id", label: "name" }, required: true },
            { name: "body", label: { en: "Note", ro: "Notă" }, type: "text", required: true },
          ],
          args: { productId: { input: "product" }, body: { input: "body" }, kind: { literal: "general" } },
        },
      },
      manifest: { reads: ["products"], acts: ["note.add"] },
      placement: { slot: "month.below-table" },
    };
    const r = await exportA2UI(form, { ...base, artifactId: "f1" });
    if (!r.ok) throw new Error(JSON.stringify(r.problems));
    const { comps } = wellFormed(r.messages);
    const picker = comps.find((c) => c.component === "ChoicePicker")! as A2UIComponent & { options: { value: string }[] };
    expect(picker.options.length).toBe(r.rows.length);
    const o = { draft: form as unknown as Draft, artifactId: "f1", rows: r.rows };
    const ok = a2uiActionToCalls({ name: A2UI_ACTIONS.submit, context: { artifact: "f1", values: { product: picker.options[0].value, body: "Late again" } } }, o);
    expect(ok).toEqual({ ok: true, intent: "note.add", calls: [{ productId: picker.options[0].value, body: "Late again", kind: "general" }], acts: ["note.add"] });
    const bad = a2uiActionToCalls({ name: A2UI_ACTIONS.submit, context: { artifact: "f1", values: { product: "p_forged", body: "x" } } }, o);
    expect(bad.ok ? "" : bad.problems[0].message).toBe("product is not one of the choices");
  });
});
