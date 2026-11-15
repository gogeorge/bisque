import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Identity } from "@bisque/core";
import { memoryExecutor } from "@bisque/ir";
import type { Artifact, Draft } from "@bisque/spec";
import { contract, createActions, createHostState, DEMO_TODAY, derivedResources, seedStore } from "../../../examples/4caster-fixture/src";
import { BisqueProvider, BisqueSlot, memoryArtifactStore, type ArtifactStore } from "../src";

afterEach(cleanup);

const ana: Identity = { tenant: "stv-foods", user: "ana", role: "member", locale: "en" };
const store = seedStore({ today: DEMO_TODAY });
const month = "2026-10-01";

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

const draft = (body: Record<string, unknown>, reads = ["sales", "key_accounts"]): Draft =>
  ({
    kind: "spec",
    body: { title: { en: "View" }, params: { month: { bind: "host.context.month" } }, ...body },
    manifest: { reads, acts: [] },
    placement: { slot: "month.below-table" },
  }) as unknown as Draft;

let seq = 0;
const artifact = (d: Draft, over: Partial<Artifact> = {}): Artifact =>
  ({
    id: `a${++seq}`,
    rev: 0,
    tenant: "stv-foods",
    owner: "ana",
    visibility: "private",
    status: "live",
    draft: d,
    contractVersion: "1",
    format: 1,
    createdAt: "2026-11-01",
    updatedAt: "2026-11-01",
    updatedBy: "ana",
    ...over,
  }) as Artifact;

async function show(drafts: (Draft | Artifact)[], identity = ana, s: ArtifactStore = memoryArtifactStore()) {
  for (const x of drafts) await s.saveRevision("kind" in x ? artifact(x) : x, null);
  render(
    <BisqueProvider config={contract} executor={memoryExecutor(() => store, derivedResources)} store={s} identity={identity}>
      <BisqueSlot id="month.below-table" context={{ month }} />
    </BisqueProvider>,
  );
  return s;
}

describe("new components render from the user's rows", () => {
  it("pie: one slice per label up to the cap, then Other, with a legend of shares", async () => {
    await show([draft({ component: "pie", data: byAccount, encode: { label: "key_accounts.name", value: "value", donut: true }, otherBucket: { maxSlices: 3 } })]);
    const card = (await screen.findByText("View")).closest("section")!;
    await waitFor(() => expect(card.querySelectorAll(".bq-pie path").length).toBe(3));
    const legend = card.querySelector(".bq-pie-legend")!;
    expect(legend.textContent).toContain("Other");
    expect(legend.textContent).toMatch(/%/);
  });

  it("scatter: one point per row", async () => {
    await show([draft({ component: "scatter", data: byAccount, encode: { x: "pieces", y: "value", label: "key_accounts.name" } })]);
    const card = (await screen.findByText("View")).closest("section")!;
    await waitFor(() => expect(card.querySelectorAll("circle").length).toBeGreaterThan(1));
    expect(card.querySelector("circle title")?.textContent).toMatch(/^[^:]+: pieces [\d,.]+, value [\d,.]+$/);
  });

  it("heatmap: a cell per pair, shaded only by the palette", async () => {
    const data = {
      ...byAccount,
      join: [...byAccount.join, { on: "product_id", to: "products" }],
      groupBy: ["key_accounts.name", "products.name"],
      measures: [byAccount.measures[0]],
      limit: 400,
    };
    await show([draft({ component: "heatmap", data, encode: { x: "key_accounts.name", y: "products.name", value: "value" } }, ["sales", "key_accounts", "products"])]);
    const card = (await screen.findByText("View")).closest("section")!;
    await waitFor(() => expect(card.querySelectorAll(".bq-heat tbody tr").length).toBeGreaterThan(1));
    const shaded = [...card.querySelectorAll<HTMLElement>(".bq-heat td")].filter((td) => td.style.background);
    expect(shaded.length).toBeGreaterThan(0);
    expect(shaded.every((td) => /^color-mix\(in srgb, rgb\(\d+, \d+, \d+\) \d+%, transparent \d+%\)$/.test(td.style.background))).toBe(true);
  });

  it("stats: several numbers from one row of measures", async () => {
    const data = {
      scan: "sales",
      where: [["month", "=", { param: "month" }]],
      measures: [
        { sum: "value_ron", as: "value" },
        { count: "*", as: "lines" },
      ],
      limit: 1,
    };
    await show([
      draft(
        {
          component: "stats",
          data,
          encode: {
            items: [
              { value: "value", format: "money" },
              { value: "lines", label: { en: "Order lines" } },
            ],
          },
        },
        ["sales"],
      ),
    ]);
    const card = (await screen.findByText("View")).closest("section")!;
    await waitFor(() => expect(card.querySelectorAll(".bq-stat").length).toBe(2));
    expect(within(card).getByText("Order lines")).toBeTruthy();
  });
});

describe("table options", () => {
  it("marks cells by rule with a word for screen readers, draws bars, and adds totals", async () => {
    await show([
      draft({
        component: "table",
        data: byAccount,
        encode: {
          columns: [{ field: "key_accounts.name" }, { field: "value", bar: true, highlight: [{ op: ">=", value: 1, tone: "good" }] }],
          totals: true,
        },
      }),
    ]);
    const card = (await screen.findByText("View")).closest("section")!;
    await waitFor(() => expect(card.querySelectorAll("tbody tr").length).toBeGreaterThan(1));
    const marked = card.querySelectorAll("td.bq-tone-good");
    expect(marked.length).toBe(card.querySelectorAll("tbody tr").length);
    expect(marked[0].querySelector(".bq-sr")?.textContent).toBe(" (good)");
    expect(card.querySelectorAll(".bq-cellbar").length).toBeGreaterThan(1);
    const total = card.querySelector("tfoot .bq-total")!;
    expect(total.textContent).toContain("Total");
  });
});

describe("captions", () => {
  it("show under the title as text (markup in one is refused by validation)", async () => {
    await show([
      draft({ component: "kpi", data: { scan: "sales", measures: [{ count: "*", as: "n" }], limit: 1 }, encode: { value: "n" }, caption: { en: "Before returns & credits" } }, [
        "sales",
      ]),
    ]);
    const caption = await screen.findByText("Before returns & credits");
    expect(caption.className).toBe("bq-caption");
  });
});

describe("rename and duplicate", () => {
  const kpi = () => draft({ component: "kpi", data: { scan: "sales", measures: [{ count: "*", as: "n" }], limit: 1 }, encode: { value: "n" } }, ["sales"]);
  const menu = async (title: string, item: string) => {
    const card = (await screen.findByText(title)).closest("section")!;
    fireEvent.click(within(card).getByRole("button", { name: "Artifact menu" }));
    fireEvent.click(within(card).getByRole("menuitem", { name: item }));
    return card;
  };

  it("renames the owner's view as a new revision", async () => {
    const s = await show([kpi()]);
    const card = await menu("View", "Rename…");
    const input = within(card).getByRole("textbox", { name: "Rename…" });
    fireEvent.change(input, { target: { value: "  Lines   this month " } });
    fireEvent.click(within(card).getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("heading", { name: "Lines this month" })).toBeTruthy();
    const [saved] = await s.list({ tenant: "stv-foods", user: "ana" });
    expect(saved.rev).toBe(2);
    expect((await s.history(saved.id)).map((r) => r.draft.body.title.en)).toEqual(["View", "Lines this month"]);
  });

  it("refuses a name with a link, and keeps the old one", async () => {
    await show([kpi()]);
    const card = await menu("View", "Rename…");
    fireEvent.change(within(card).getByRole("textbox"), { target: { value: "see https://evil.example" } });
    fireEvent.click(within(card).getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/HTML, CSS or URLs/)).toBeTruthy();
    expect(within(card).getByRole("textbox")).toBeTruthy();
  });

  it("offers Rename only on the user's own views", async () => {
    await show([artifact(kpi(), { owner: "mihai", visibility: "workspace" })]);
    const card = (await screen.findByText("View")).closest("section")!;
    fireEvent.click(within(card).getByRole("button", { name: "Artifact menu" }));
    expect(within(card).queryByRole("menuitem", { name: "Rename…" })).toBeNull();
    expect(within(card).getByRole("menuitem", { name: "Duplicate" })).toBeTruthy();
  });

  it("copies someone else's shared view as a private one of the user's, without their prompts", async () => {
    const theirs = artifact(kpi(), { owner: "mihai", visibility: "workspace", history: [{ role: "user", text: "mihai's private wording" }] });
    const s = await show([theirs]);
    await menu("View", "Duplicate");
    await screen.findByRole("heading", { name: "View (copy)" });
    const copy = (await s.list({ tenant: "stv-foods", user: "ana" })).find((a) => a.id !== theirs.id)!;
    expect(copy).toMatchObject({ owner: "ana", visibility: "private", rev: 1 });
    expect(copy.history).toBeUndefined();
    expect(copy.draft.body.data).toEqual(theirs.draft.body.data);
  });

  it("refuses to copy a view that reads what the user's role may not", async () => {
    const restricted = { ...contract, resources: { ...contract.resources, sales: { ...contract.resources.sales, read: ["admin"] } } } as typeof contract;
    const s = memoryArtifactStore();
    await s.saveRevision(artifact(kpi(), { owner: "boss", visibility: "workspace" }), null);
    render(
      <BisqueProvider config={restricted} executor={memoryExecutor(() => store, derivedResources)} store={s} identity={ana}>
        <BisqueSlot id="month.below-table" context={{ month }} />
      </BisqueProvider>,
    );
    // The view itself is broken for this role, so it offers no Duplicate at all.
    const card = (await screen.findByText("View")).closest("section")!;
    fireEvent.click(within(card).getByRole("button", { name: "Artifact menu" }));
    expect(within(card).queryByRole("menuitem", { name: "Duplicate" })).toBeNull();
  });
});

describe("targets", () => {
  it("draw a dashed line on a bar chart and progress under a number", async () => {
    await show([
      draft({ component: "bar", data: byAccount, encode: { x: "key_accounts.name", y: "value", target: { value: 30000, label: { en: "Goal" } } } }),
      draft(
        {
          component: "kpi",
          data: { scan: "sales", where: [["month", "=", { param: "month" }]], measures: [{ sum: "value_ron", as: "v" }], limit: 1 },
          encode: { value: "v", target: { value: 1 } },
          title: { en: "Total" },
        },
        ["sales"],
      ),
    ]);
    const bar = (await screen.findByText("View")).closest("section")!;
    await waitFor(() => expect(bar.querySelector(".bq-target line")).toBeTruthy());
    expect(bar.querySelector(".bq-target text")?.textContent).toMatch(/^Goal: 30,000$/);
    const kpi = (await screen.findByText("Total")).closest("section")!;
    const bar2 = await within(kpi).findByRole("progressbar");
    // Far past a target of 1: the bar is full and done.
    expect(bar2.getAttribute("aria-valuenow")).toBe("100");
    expect(kpi.querySelector(".bq-progress-fill.bq-done")).toBeTruthy();
  });
});

describe("entry forms", () => {
  it("call the declared intent with the typed values, through the host's runner", async () => {
    const host = createHostState(seedStore({ today: DEMO_TODAY }));
    const s = memoryArtifactStore();
    const d = {
      kind: "spec",
      body: {
        component: "form",
        title: { en: "Add a note" },
        data: { scan: "products", select: ["id", "name"], orderBy: [["name", "asc"]], limit: 200 },
        encode: {
          intent: "note.add",
          label: { en: "Add note" },
          fields: [
            { name: "product", label: { en: "Product" }, type: "select", options: { value: "id", label: "name" }, required: true },
            { name: "text", label: { en: "Note" }, type: "text", required: true },
          ],
          args: { productId: { input: "product" }, body: { input: "text" }, kind: { literal: "supplier_delay" } },
        },
      },
      manifest: { reads: ["products"], acts: ["note.add"] },
      placement: { slot: "month.below-table" },
    } as unknown as Draft;
    await s.saveRevision(artifact(d), null);
    render(
      <BisqueProvider config={contract} executor={memoryExecutor(host.get, derivedResources)} store={s} intents={createActions(host) as never} identity={ana}>
        <BisqueSlot id="month.below-table" context={{ month }} />
      </BisqueProvider>,
    );
    const card = (await screen.findByText("Add a note")).closest("section")!;
    const product = host.get().products[0];
    const before = host.get().notes.length;
    fireEvent.change(await within(card).findByRole("combobox", { name: /Product/ }), { target: { value: product.id } });
    fireEvent.change(within(card).getByRole("textbox", { name: /Note/ }), { target: { value: "Supplier is late by a week" } });
    fireEvent.click(within(card).getByRole("button", { name: "Add note" }));
    await waitFor(() => expect(host.get().notes.length).toBe(before + 1));
    expect(host.get().notes.at(-1)).toMatchObject({ product_id: product.id, body: "Supplier is late by a week", kind: "supplier_delay" });
    expect(await within(card).findByRole("status")).toBeTruthy();
  });
});
