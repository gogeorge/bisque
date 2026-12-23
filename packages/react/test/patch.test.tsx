import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { defineBisque, type ContractInput } from "@bisquejs/contract";
import { memoryExecutor } from "@bisquejs/ir";
import type { AnyDraft, PatchDraft, ProposeRequest, ProposeResponse } from "@bisquejs/spec";
import { financeContract } from "../../../examples/finance-fixture/src";
import { BisqueCustomize, BisqueProvider, BisqueSlot, memoryArtifactStore, useExtension, useSurface, type ArtifactStore, type ConductorClient } from "../src";

const contract = defineBisque({
  ...(financeContract as unknown as ContractInput),
  surfaces: { "nav.main": { label: "in the menu", items: { home: { label: "Home", required: true }, bills: { label: "Bills" }, history: { label: "History" } } } },
  extensionPoints: { "invoices.extra": { row: "invoices", returns: "number" }, "invoices.tone": { row: "invoices", returns: "tone" } },
});
const menu = (change: PatchDraft["change"]): PatchDraft => ({ kind: "patch", title: { en: "Shorter menu" }, change, placement: { slot: "nav.main" } });

function Menu() {
  const items = useSurface("nav.main").filter((i) => !i.hidden);
  return (
    <nav aria-label="menu">
      {items.map((i) => (
        <span key={i.id} data-item={i.id}>
          {i.label}
        </span>
      ))}
    </nav>
  );
}
const ROWS = [
  { id: "1", amount: 100, paid_amount: 40, status: "sent" },
  { id: "2", amount: 80, paid_amount: 80, status: "paid" },
  { id: "3", amount: 80, status: "sent" },
];
function Invoices() {
  const { columns, tone } = useExtension("invoices.extra");
  const marks = useExtension("invoices.tone");
  return (
    <ul>
      {ROWS.map((r) => (
        <li key={r.id} data-tone={marks.tone(r) ?? tone(r) ?? ""}>
          {columns.map((c) => `${c.title}: ${c.text(r)}`).join("|")}
        </li>
      ))}
    </ul>
  );
}

function setup(opts: { answers?: ProposeResponse[]; store?: ArtifactStore; user?: string; role?: string } = {}) {
  const store = opts.store ?? memoryArtifactStore();
  const sent: ProposeRequest[] = [];
  const conductor = {
    propose: async (r: ProposeRequest) => {
      sent.push(r);
      return opts.answers![Math.min(sent.length - 1, opts.answers!.length - 1)];
    },
    diagnostics: async () => ({ type: "ok" as const }),
  } as ConductorClient;
  const view = render(
    <BisqueProvider
      config={contract}
      executor={memoryExecutor(() => ({ customers: [], suppliers: [], invoices: [], bills: [], bank_accounts: [] }) as never)}
      store={store}
      conductor={conductor}
      identity={{ tenant: "t", user: opts.user ?? "ana", role: opts.role ?? "member", locale: "en" }}
      today="2026-06-10"
    >
      <Menu />
      <BisqueCustomize target="nav.main" />
      <Invoices />
      <BisqueSlot id="dashboard.main" />
    </BisqueProvider>,
  );
  const shown = () => [...view.container.querySelectorAll("[data-item]")].map((x) => x.textContent);
  return { store, sent, view, shown };
}
const response = (draft: PatchDraft): ProposeResponse => ({ type: "patch", proposalId: "p", draft, repaired: false });
const save = (store: ArtifactStore, draft: AnyDraft, over: Record<string, unknown> = {}) =>
  store.saveRevision(
    {
      id: `a_${Math.random()}`,
      rev: 0,
      tenant: "t",
      owner: "ana",
      visibility: "private",
      status: "live",
      draft,
      contractVersion: "1.0.0",
      format: 1,
      createdAt: "2026-06-01",
      updatedAt: "2026-06-01",
      updatedBy: "ana",
      ...over,
    },
    null,
  );

async function ask(prompt: string) {
  fireEvent.change(await screen.findByLabelText("Describe a view or a tool…"), { target: { value: prompt } });
  await waitFor(() => expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
}

afterEach(cleanup);

describe("patches to the host's own screens", () => {
  it("previews on the live menu, puts it back on Discard, and keeps it on Apply", async () => {
    const { shown, store, sent } = setup({ answers: [response(menu({ hide: ["history"], rename: { bills: { en: "Payables" } } }))] });
    expect(shown()).toEqual(["Home", "Bills", "History"]);
    fireEvent.click(screen.getByRole("button", { name: "Customize" }));
    await ask("hide history and call bills payables");
    await waitFor(() => expect(shown()).toEqual(["Home", "Payables"]));
    expect(sent[0].context.slot).toBe("nav.main");
    expect(screen.getByText("Hides “History”.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(shown()).toEqual(["Home", "Bills", "History"]));
    expect(await store.list({ tenant: "t", user: "ana" })).toHaveLength(0);

    await ask("again please");
    fireEvent.click(await screen.findByRole("button", { name: "Apply" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(shown()).toEqual(["Home", "Payables"]));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(shown()).toEqual(["Home", "Bills", "History"]));
  });

  it("revises a saved patch in place, and can remove it", async () => {
    const store = memoryArtifactStore();
    await save(store, menu({ hide: ["history"] }));
    const { shown, view } = setup({ store, answers: [response(menu({ hide: ["bills"] }))] });
    await waitFor(() => expect(shown()).toEqual(["Home", "Bills"]));
    fireEvent.click(screen.getByRole("button", { name: "Revise…" }));
    await ask("bills instead");
    // The preview stands in for the saved patch rather than adding to it.
    await waitFor(() => expect(shown()).toEqual(["Home", "History"]));
    fireEvent.click(await screen.findByRole("button", { name: "Apply" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const saved = await store.list({ tenant: "t", user: "ana" });
    expect(saved.map((a) => a.rev)).toEqual([2]);
    fireEvent.click(within(view.container.querySelector("[data-bisque-customize]") as HTMLElement).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(shown()).toEqual(["Home", "Bills", "History"]));
  });

  it("never overwrites the view it was asked from", async () => {
    const store = memoryArtifactStore();
    const kpi = {
      kind: "spec",
      body: { version: 1, title: { en: "Invoices" }, component: "kpi", data: { scan: "invoices", measures: [{ count: "*", as: "n" }], limit: 1 }, encode: { value: "n" } },
      manifest: { reads: ["invoices"], acts: [] },
      placement: { slot: "dashboard.main" },
    } as unknown as AnyDraft;
    const view = await save(store, kpi);
    setup({ store, answers: [response(menu({ hide: ["history"] }))] });
    fireEvent.click(await screen.findByRole("button", { name: "Artifact menu" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Revise…" }));
    await ask("also hide history in the menu");
    fireEvent.click(await screen.findByRole("button", { name: "Apply" }));
    await waitFor(async () => expect(await store.list({ tenant: "t", user: "ana" })).toHaveLength(2));
    expect((await store.get(view.id))?.draft).toEqual(kpi);
  });

  it("applies the team's patches under the user's own, and skips one the contract no longer allows", async () => {
    const store = memoryArtifactStore();
    await save(store, menu({ show: ["history"] }), { createdAt: "2026-05-01" });
    await save(store, menu({ hide: ["history", "bills"] }), { owner: "bob", ownerName: "Bob", visibility: "workspace" });
    await save(store, menu({ hide: ["gone"] }));
    const { shown } = setup({ store });
    await waitFor(() => expect(shown()).toEqual(["Home", "History"]));
    expect(screen.getByText("by Bob")).toBeTruthy();
    expect(screen.getByText("Needs attention")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide for me" }));
    await waitFor(() => expect(shown()).toEqual(["Home", "Bills", "History"]));
  });

  it("adds computed cells and tones to host rows, and leaves a row without the field empty", async () => {
    const store = memoryArtifactStore();
    await save(store, {
      kind: "patch",
      title: { en: "Still to pay" },
      cell: { value: { sub: [{ col: "amount" }, { col: "paid_amount" }] }, format: "money" },
      placement: { slot: "invoices.extra" },
    });
    await save(store, {
      kind: "patch",
      title: { en: "Paid in green" },
      cell: { tones: [{ when: [["status", "=", "paid"]], tone: "good" }] },
      placement: { slot: "invoices.tone" },
    });
    const { view } = setup({ store });
    const rows = () => [...view.container.querySelectorAll("li[data-tone]")].map((x) => [x.textContent, x.getAttribute("data-tone")]);
    await waitFor(() =>
      expect(rows()).toEqual([
        ["Still to pay: 60", ""],
        ["Still to pay: 0", "good"],
        ["Still to pay: ", ""],
      ]),
    );
  });
});
