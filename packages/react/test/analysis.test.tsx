import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { memoryExecutor } from "@bisquejs/ir";
import type { Draft } from "@bisquejs/spec";
import { analysisDraft, financeContract, seedFinance, FINANCE_TODAY } from "../../../examples/finance-fixture/src";
import { ArtifactBody, BisqueProvider, fileName, memoryArtifactStore, toCsv } from "../src";

afterEach(cleanup);

function show(contract = financeContract) {
  const store = seedFinance();
  const view = render(
    <BisqueProvider
      config={contract}
      executor={memoryExecutor(() => store)}
      store={memoryArtifactStore()}
      identity={{ tenant: "t", user: "u", role: "member", locale: "en" }}
      today={FINANCE_TODAY}
    >
      <ArtifactBody draft={analysisDraft as unknown as Draft} artifactId="a1" context={{}} />
    </BisqueProvider>,
  );
  const block = (i: number) => view.container.querySelector(`[data-bisque-block="${i}"]`) as HTMLElement | null;
  return { store, view, block };
}

describe("a tabbed analysis board", () => {
  it("shows one tab at a time and runs only that tab's cards", async () => {
    const { block } = show();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((x) => x.textContent)).toEqual(["Trends", "Customers", "Cash"]);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(block(1)?.querySelectorAll("tbody tr")).toHaveLength(6));
    expect(block(2)).toBeNull();
    fireEvent.click(tabs[1]);
    await waitFor(() => expect(block(2)?.querySelectorAll("path")).toHaveLength(4));
    expect(block(1)).toBeNull();
    expect(block(2)?.textContent).toContain("Other customers");
  });

  it("searches as you type and filters every card that reads a clicked slice", async () => {
    const { store, block } = show();
    fireEvent.click(screen.getAllByRole("tab")[1]);
    const sent = store.invoices.filter((i) => i.status === "sent");
    await waitFor(() => expect(block(4)?.querySelectorAll("tbody tr")).toHaveLength(sent.length));
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "birch" } });
    await waitFor(() => expect(block(4)?.querySelectorAll("tbody tr").length).toBeLessThan(sent.length));
    for (const r of block(4)!.querySelectorAll("tbody tr")) expect(r.textContent).toContain("Birch Retail");
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "" } });
    await waitFor(() => expect(block(4)?.querySelectorAll("tbody tr")).toHaveLength(sent.length));

    // Click the biggest slice: the pick chip shows it and the table keeps only that customer.
    const slice = block(2)!.querySelector("path[role=button]") as SVGPathElement;
    fireEvent.click(slice);
    const chip = await screen.findByText(/^Customer: /);
    const name = chip
      .textContent!.replace(/^Customer: /, "")
      .replace("×", "")
      .trim();
    await waitFor(() => {
      const rows = [...block(4)!.querySelectorAll("tbody tr")];
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.textContent!.includes(name))).toBe(true);
    });
    fireEvent.click(screen.getByRole("button", { name: "Clear Customer" }));
    await waitFor(() => expect(block(4)?.querySelectorAll("tbody tr")).toHaveLength(sent.length));
  });

  it("computes the runway from the data and draws the bridge, forecast and gauge", async () => {
    const { store, view, block } = show();
    fireEvent.click(screen.getAllByRole("tab")[2]);
    const cash = store.bank_accounts.reduce((a, b) => a + b.balance, 0);
    await waitFor(() => expect(view.container.querySelector('[data-metric="cash"]')?.textContent).toContain(Math.round(cash).toLocaleString("en")));
    await waitFor(() => expect(view.container.querySelector('[data-metric="runway"]')?.textContent).toMatch(/\d/));
    await waitFor(() => expect(block(7)?.querySelectorAll("rect").length).toBe(7));
    await waitFor(() => expect(block(9)?.querySelector(".bq-gauge-value")?.textContent).toMatch(/%/));
    // The forecast: dashed beyond the last month, its likely range shaded, and a note on how it was made.
    await waitFor(() => expect(block(8)?.querySelector("[data-bisque-forecast]")).not.toBeNull());
    expect(block(8)?.querySelector("[data-bisque-range]")).not.toBeNull();
    const note = block(8)?.querySelector("[data-bisque-forecast-note]")?.textContent ?? "";
    expect(note).toMatch(/^revenue: forecast from (a straight line|the recent trend, fading out)/);
    expect(note).toContain("Shaded: where it should land 80% of the time.");
  });
});

describe("exports", () => {
  it("are on by default, and a contract can turn them off or keep them to some roles", async () => {
    let shown = show();
    await waitFor(() => expect(shown.block(1)?.querySelector("[data-bisque-export=csv]")).not.toBeNull());
    cleanup();
    shown = show({ ...financeContract, exports: { csv: false } });
    await waitFor(() => expect(shown.block(1)?.querySelectorAll("tbody tr")).toHaveLength(6));
    expect(shown.block(1)?.querySelector("[data-bisque-export]")).toBeNull();
    cleanup();
    shown = show({ ...financeContract, exports: { roles: ["admin"] } });
    await waitFor(() => expect(shown.block(1)?.querySelectorAll("tbody tr")).toHaveLength(6));
    expect(shown.block(1)?.querySelector("[data-bisque-export]")).toBeNull();
  });

  it("download the rows on screen", async () => {
    const urls: Blob[] = [];
    URL.createObjectURL = vi.fn((b: Blob) => {
      urls.push(b);
      return "blob:x";
    }) as never;
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const { block } = show();
    await waitFor(() => expect(block(1)?.querySelector("[data-bisque-export=csv]")).not.toBeNull());
    fireEvent.click(block(1)!.querySelector("[data-bisque-export=csv]")!);
    expect(click).toHaveBeenCalledTimes(1);
    expect(urls).toHaveLength(1);
    click.mockRestore();
  });

  it("escape cells a spreadsheet would run as formulas", () => {
    const csv = toCsv(
      [
        { a: '=HYPERLINK("http://x")', b: 1 },
        { a: "+1", b: -2 },
        { a: "@SUM(A1)", b: null },
        { a: "plain, with comma", b: 3 },
      ],
      [
        { field: "a", label: "name" },
        { field: "b", label: "-total" },
      ],
    );
    expect(csv.split("\r\n")).toEqual(["name,'-total", '"\'=HYPERLINK(""http://x"")",1', "'+1,-2", "'@SUM(A1),", '"plain, with comma",3', ""]);
    expect(fileName("Revenue / <script>", "csv")).toBe("Revenue script.csv");
  });
});
