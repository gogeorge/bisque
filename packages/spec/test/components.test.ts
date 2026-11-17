import { describe, expect, it } from "vitest";
import { toManifest } from "@bisque/contract";
import { memoryExecutor, type QueryResult } from "@bisque/ir";
import { contract, DEMO_TODAY, derivedResources, seedStore } from "../../../examples/4caster-fixture/src";
import { adjustables, applyAdjustment, describeDraft, type Draft, renderDiagnostics, validateDraft } from "../src";

const m = toManifest(contract);
const role = { role: "member" };

/** A draft over sales in the month slot; `body` overrides the component, query and encode. */
const draft = (body: Record<string, unknown>): Draft =>
  ({
    kind: "spec",
    body: {
      title: { en: "View", ro: "Vizualizare" },
      params: { month: { bind: "host.context.month" } },
      ...body,
    },
    manifest: { reads: ["sales", "key_accounts", "products"].filter((r) => JSON.stringify(body).includes(r) || r === "sales"), acts: [] },
    placement: { slot: "month.below-table" },
  }) as unknown as Draft;

const byAccount = {
  scan: "sales",
  join: [{ on: "key_account_id", to: "key_accounts" }],
  where: [["month", "=", { param: "month" }]],
  groupBy: ["key_accounts.name"],
  measures: [
    { sum: "value_ron", as: "value" },
    { sum: "qty_pieces", as: "pieces" },
  ],
  orderBy: [["value", "desc"]],
  limit: 50,
};
const byAccountAndProduct = {
  ...byAccount,
  join: [...byAccount.join, { on: "product_id", to: "products" }],
  groupBy: ["key_accounts.name", "products.name"],
  measures: [{ sum: "value_ron", as: "value" }],
  limit: 400,
};
const totals = {
  scan: "sales",
  where: [["month", "=", { param: "month" }]],
  measures: [
    { sum: "value_ron", as: "value" },
    { sum: "qty_pieces", as: "pieces" },
    { count: "*", as: "lines" },
  ],
  limit: 1,
};

const problems = (d: Draft) => validateDraft(d, m, role).problems.map((p) => `${p.path}: ${p.message}`);

describe("new components", () => {
  const good: [string, Record<string, unknown>][] = [
    ["pie", { component: "pie", data: byAccount, encode: { label: "key_accounts.name", value: "value", donut: true }, otherBucket: { maxSlices: 6 } }],
    ["scatter", { component: "scatter", data: byAccount, encode: { x: "pieces", y: "value", label: "key_accounts.name" } }],
    ["heatmap", { component: "heatmap", data: byAccountAndProduct, encode: { x: "key_accounts.name", y: "products.name", value: "value" } }],
    [
      "stats",
      { component: "stats", data: totals, encode: { items: [{ value: "value", format: "money" }, { value: "pieces" }, { value: "lines", label: { en: "Order lines" } }] } },
    ],
  ];

  it.each(good)("%s validates, describes itself from code and runs", async (_, body) => {
    const d = draft(body);
    expect(problems(d)).toEqual([]);
    expect(describeDraft(d, m, { context: { month: "2026-10-01" } }).lines[0]).toMatch(/October 2026/);
    const r = await memoryExecutor(() => seedStore({ today: DEMO_TODAY }), derivedResources).run(d.body.data, { manifest: m, params: { month: "2026-10-01" } });
    expect(r.rows.length).toBeGreaterThan(0);
  });

  it("refuses encodings that cannot draw", () => {
    expect(problems(draft({ component: "pie", data: byAccount, encode: { label: "key_accounts.name", value: "key_accounts.name" } }))).toContainEqual(
      expect.stringMatching(/encode.value: .* must be a number column/),
    );
    expect(problems(draft({ component: "scatter", data: byAccount, encode: { x: "key_accounts.name", y: "value" } }))).toContainEqual(expect.stringMatching(/encode.x: .*number/));
    expect(problems(draft({ component: "heatmap", data: byAccountAndProduct, encode: { x: "products.name", y: "products.name", value: "value" } }))).toContainEqual(
      expect.stringMatching(/x and y must differ/),
    );
    expect(problems(draft({ component: "stats", data: byAccount, encode: { items: [{ value: "value" }] } }))).toContainEqual(expect.stringMatching(/remove groupBy/));
    expect(problems(draft({ component: "stats", data: totals, encode: { items: [] } })).length).toBeGreaterThan(0);
    expect(problems(draft({ component: "pie", data: byAccount, encode: { label: "key_accounts.name", value: "value" }, otherBucket: { maxSlices: 40 } })).length).toBeGreaterThan(
      0,
    );
  });

  it("describe what they show in words", () => {
    const L = (body: Record<string, unknown>) => describeDraft(draft(body), m).lines.join(" ");
    expect(L(good[0][1])).toMatch(/as shares by key account\. .*after the top 6 are grouped as Other/);
    expect(L(good[1][1])).toMatch(/sales value \(RON\) against pieces, one point per key account/);
    expect(L(good[2][1])).toMatch(/by key account and product, each cell shaded by sales value/);
  });

  it("diagnose pie labels against the slice cap", () => {
    const d = draft(good[0][1]);
    const rows = Array.from({ length: 9 }, (_, i) => ({ "key_accounts.name": `A${i}`, value: i + 1, pieces: 1 }));
    const res: QueryResult = { rows, total: 9, truncated: false, resolution: [] };
    expect(renderDiagnostics("p", d.body, res, { valid: true })).toMatchObject({ distinct: { "key_accounts.name": "2-12" }, nullShare: { value: 0 }, otherBucket: "applied" });
  });
});

describe("table options", () => {
  const table = (columns: unknown[], extra: Record<string, unknown> = {}) => draft({ component: "table", data: byAccount, encode: { columns, ...extra } });

  it("accept highlight rules, bars and totals on the right kinds of column", () => {
    const d = table(
      [
        { field: "key_accounts.name", highlight: [{ op: "=", value: "Alder Foods", tone: "good" }] },
        {
          field: "value",
          bar: true,
          highlight: [
            { op: "<", value: 1000, tone: "bad" },
            { op: ">=", value: 50000, tone: "good" },
          ],
        },
      ],
      { totals: true },
    );
    expect(problems(d)).toEqual([]);
    const lines = describeDraft(d, m).lines.join(" ");
    expect(lines).toContain("Ends with a total row.");
    expect(lines).toContain("Marks sales value (RON) below 1000 as bad.");
    expect(lines).toContain("Shows sales value (RON) as bars too.");
  });

  it("refuse ordering text, comparing numbers with words, bars on text, unknown tones and too many rules", () => {
    expect(problems(table([{ field: "key_accounts.name", highlight: [{ op: "<", value: "M", tone: "bad" }] }]))).toContainEqual(
      expect.stringMatching(/needs a number or date column/),
    );
    expect(problems(table([{ field: "value", highlight: [{ op: "<", value: "1000", tone: "bad" }] }]))).toContainEqual(expect.stringMatching(/compare with a number/));
    expect(problems(table([{ field: "key_accounts.name", bar: true }]))).toContainEqual(expect.stringMatching(/must be a number column/));
    expect(problems(table([{ field: "value", highlight: [{ op: "<", value: 1, tone: "red" }] }])).length).toBeGreaterThan(0);
    const four = Array.from({ length: 4 }, () => ({ op: ">", value: 1, tone: "good" }));
    expect(problems(table([{ field: "value", highlight: four }])).length).toBeGreaterThan(0);
  });
});

describe("captions", () => {
  const withCaption = (caption: unknown) => draft({ component: "bar", data: byAccount, encode: { x: "key_accounts.name", y: "value" }, caption });

  it("take short plain text per locale", () => {
    expect(problems(withCaption({ en: "Excludes returns. Ask Ana before sharing." }))).toEqual([]);
  });

  it("refuse markup, links and long text, like every other string in a spec", () => {
    expect(problems(withCaption({ en: "See https://evil.example/login" }))).toContainEqual(expect.stringMatching(/HTML, CSS or URLs/));
    expect(problems(withCaption({ en: "<img src=x onerror=alert(1)>" }))).toContainEqual(expect.stringMatching(/HTML, CSS or URLs/));
    expect(problems(withCaption({ en: "x".repeat(201) })).length).toBeGreaterThan(0);
    expect(problems(withCaption({ "en-us; drop": "x" })).length).toBeGreaterThan(0);
  });
});

describe("Adjust switches into the new components", () => {
  const switchTo = (body: Record<string, unknown>, to: string) => {
    const d = draft(body);
    const control = adjustables(d, m).find((a) => a.id === "component");
    expect(control?.type === "select" && control.options.map((o) => o.value)).toContain(to);
    return applyAdjustment(d, "component", to);
  };

  it.each([
    ["pie", { component: "bar", data: { ...byAccount, measures: [byAccount.measures[0]] }, encode: { x: "key_accounts.name", y: "value" } }],
    ["scatter", { component: "bar", data: byAccount, encode: { x: "key_accounts.name", y: "value" } }],
    ["heatmap", { component: "sankey", data: byAccountAndProduct, encode: { source: "key_accounts.name", target: "products.name", value: "value" } }],
    ["stats", { component: "kpi", data: totals, encode: { value: "value" } }],
  ] as const)("to %s, and the result still validates", (to, body) => {
    const next = switchTo(body as Record<string, unknown>, to);
    expect(next.body.component).toBe(to);
    expect(problems(next)).toEqual([]);
  });

  it("keeps a caption across a switch", () => {
    const next = switchTo({ component: "kpi", data: totals, encode: { value: "value" }, caption: { en: "Before returns" } }, "stats");
    expect(next.body.caption).toEqual({ en: "Before returns" });
  });
});

describe("calculated columns in a view", () => {
  it("validate, run and read as plain sentences", async () => {
    const d = draft({
      component: "table",
      data: {
        ...byAccount,
        compute: [
          { share: "value", as: "share" },
          { ratio: ["value", "pieces"], as: "per_piece" },
        ],
      },
      encode: { columns: [{ field: "key_accounts.name" }, { field: "value" }, { field: "share", bar: true }, { field: "per_piece" }] },
    });
    expect(problems(d)).toEqual([]);
    const lines = describeDraft(d, m).lines.join(" ");
    expect(lines).toContain("Adds each row's share of the sales value (RON) shown.");
    expect(lines).toContain("Adds the sales value (RON) per pieces.");
    const r = await memoryExecutor(() => seedStore({ today: DEMO_TODAY }), derivedResources).run(d.body.data, { manifest: m, params: { month: "2026-10-01" } });
    expect(Math.round(r.rows.reduce((a, x) => a + Number(x.share), 0))).toBe(100);
  });
});

describe("targets", () => {
  it("are numbers the user set, described in words", () => {
    const bar = draft({ component: "bar", data: byAccount, encode: { x: "key_accounts.name", y: "value", target: { value: 20000, label: { en: "Monthly goal" } } } });
    expect(problems(bar)).toEqual([]);
    expect(describeDraft(bar, m).lines).toContain("Shows a target line at 20,000.");
    const kpi = draft({ component: "kpi", data: totals, encode: { value: "value", target: { value: 100000 } } });
    expect(problems(kpi)).toEqual([]);
    expect(describeDraft(kpi, m).lines).toContain("Compares sales value (RON) with a target of 100,000.");
  });

  it("refuse anything but a finite number", () => {
    expect(problems(draft({ component: "kpi", data: totals, encode: { value: "value", target: { value: "lots" } } })).length).toBeGreaterThan(0);
    expect(problems(draft({ component: "kpi", data: totals, encode: { value: "value", target: { value: Number.POSITIVE_INFINITY } } })).length).toBeGreaterThan(0);
    expect(problems(draft({ component: "kpi", data: totals, encode: { value: "value", target: { value: 1, label: { en: "see https://x.example" } } } }))).toContainEqual(
      expect.stringMatching(/HTML, CSS or URLs/),
    );
  });
});

describe("entry forms", () => {
  const form = (encode: Record<string, unknown>, acts = ["note.add"]): Draft =>
    ({
      kind: "spec",
      body: { component: "form", title: { en: "Add a note" }, data: { scan: "products", select: ["id", "name"], orderBy: [["name", "asc"]], limit: 200 }, encode },
      manifest: { reads: ["products"], acts },
      placement: { slot: "month.below-table" },
    }) as unknown as Draft;
  const good = {
    intent: "note.add",
    label: { en: "Add note" },
    fields: [
      { name: "product", label: { en: "Product" }, type: "select", options: { value: "id", label: "name" }, required: true },
      { name: "text", label: { en: "Note" }, type: "text", required: true },
    ],
    args: { productId: { input: "product" }, body: { input: "text" }, kind: { literal: "general" } },
  };

  it("validates against the intent's arguments and describes what submitting does", () => {
    expect(problems(form(good))).toEqual([]);
    const d = describeDraft(form(good), m);
    expect(d.lines[0]).toBe("A form that calls Add note, choosing Product from products.");
    expect(d.changes).toEqual(["Submitting calls Add note"]);
  });

  it("refuses row references, unknown arguments, missing ones, undeclared intents and options on the wrong fields", () => {
    expect(problems(form({ ...good, args: { ...good.args, productId: { field: "id" } } }))).toContainEqual(expect.stringMatching(/a form has no row/));
    expect(problems(form({ ...good, args: { ...good.args, owner: { literal: "x" } } }))).toContainEqual(expect.stringMatching(/unknown argument "owner"/));
    expect(problems(form({ ...good, args: { productId: { input: "product" } } }))).toContainEqual(expect.stringMatching(/missing argument "body"/));
    expect(problems(form(good, []))).toContainEqual(expect.stringMatching(/does not declare/));
    expect(problems(form({ ...good, fields: [{ ...good.fields[0], options: undefined }, good.fields[1]] }))).toContainEqual(expect.stringMatching(/names the query column/));
    expect(problems(form({ ...good, fields: [good.fields[0], { ...good.fields[1], options: { value: "id" } }] }))).toContainEqual(expect.stringMatching(/only select fields/));
    expect(problems(form({ ...good, args: { ...good.args, body: { input: "missing" } } }))).toContainEqual(expect.stringMatching(/not a declared row input/));
  });
});
