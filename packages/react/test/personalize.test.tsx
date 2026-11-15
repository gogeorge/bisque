import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import type { Identity } from "@bisque/core";
import { memoryExecutor } from "@bisque/ir";
import { contract, DEMO_TODAY, derivedResources, seedStore } from "../../../examples/4caster-fixture/src";
import {
  BisqueProvider,
  BisqueSlot,
  COLORBLIND_PALETTE,
  DisplaySettings,
  memoryArtifactStore,
  memoryPreferenceStore,
  NavCustomizer,
  type PreferenceStore,
  sortRows,
  useDefault,
  usePersonalNav,
  useSavedFilters,
  useTableColumns,
} from "../src";

afterEach(cleanup);

const ana: Identity = { tenant: "stv-foods", user: "ana", role: "member", locale: "en" };
const store = seedStore({ today: DEMO_TODAY });
const wrap =
  (prefs: PreferenceStore, identity = ana) =>
  ({ children }: { children: ReactNode }) => (
    <BisqueProvider config={contract} executor={memoryExecutor(() => store, derivedResources)} store={memoryArtifactStore()} identity={identity} preferences={prefs}>
      {children}
    </BisqueProvider>
  );

const NAV = [
  { id: "month", label: "Month" },
  { id: "campaigns", label: "Campaigns" },
  { id: "automations", label: "Automations" },
];

describe("navigation", () => {
  it("hides, renames and reorders for this user, and ignores entries the host dropped", async () => {
    const prefs = memoryPreferenceStore();
    const { result } = renderHook(() => usePersonalNav("sidebar", NAV), { wrapper: wrap(prefs) });
    await act(() => result.current.setHidden("campaigns", true));
    await act(() => result.current.rename("month", "  This\\u0000 month  "));
    await act(() => result.current.move("automations", -1));
    expect(result.current.items).toEqual([
      { id: "month", label: "This\\u0000 month" },
      { id: "automations", label: "Automations" },
    ]);
    await act(() => result.current.rename("month", "x".repeat(200)));
    expect(result.current.items[0].label).toHaveLength(80);
    // Another user, and a host that dropped an entry, see none of it.
    const other = renderHook(() => usePersonalNav("sidebar", NAV), { wrapper: wrap(prefs, { ...ana, user: "mihai" }) });
    await waitFor(() => expect(other.result.current.items.map((i) => i.label)).toEqual(["Month", "Campaigns", "Automations"]));
    const fewer = renderHook(() => usePersonalNav("sidebar", NAV.slice(0, 1)), { wrapper: wrap(prefs) });
    await waitFor(() => expect(fewer.result.current.items).toEqual([{ id: "month", label: "x".repeat(80) }]));
  });

  it("strips control characters from names", async () => {
    const { result } = renderHook(() => usePersonalNav("sidebar", NAV), { wrapper: wrap(memoryPreferenceStore()) });
    await act(() => result.current.rename("month", "Mon\u0000th\u0007"));
    expect(result.current.items[0].label).toBe("Mon th");
  });

  it("has an editor the host can place in its settings", async () => {
    render(<NavCustomizer listId="sidebar" items={NAV} />, { wrapper: wrap(memoryPreferenceStore()) });
    fireEvent.click(screen.getByRole("checkbox", { name: "Show: Campaigns" }));
    await waitFor(() => expect((screen.getByRole("checkbox", { name: "Show: Campaigns" }) as HTMLInputElement).checked).toBe(false));
    expect((screen.getByRole("button", { name: "Move up: Month" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("host table columns", () => {
  const COLS = [
    { id: "name", label: "Product" },
    { id: "qty", label: "Pieces" },
  ];

  it("shows, orders and sorts, and never hides the last column", async () => {
    const { result } = renderHook(() => useTableColumns("lots", COLS), { wrapper: wrap(memoryPreferenceStore()) });
    await act(() => result.current.move("qty", -1));
    await act(() => result.current.setHidden("name", true));
    expect(result.current.columns).toEqual([{ id: "qty", label: "Pieces" }]);
    await act(() => result.current.setHidden("qty", true));
    expect(result.current.columns).toEqual([{ id: "qty", label: "Pieces" }]);
    await act(() => result.current.setSort("qty", "desc"));
    await act(() => result.current.setSort("nope", "asc"));
    expect(result.current.sort).toBeUndefined();
    await act(() => result.current.setSort("qty", "desc"));
    expect(sortRows([{ qty: 2 }, { qty: 10 }, { qty: null }], result.current.sort).map((r) => r.qty)).toEqual([10, 2, null]);
  });
});

describe("saved filters", () => {
  it("validate against the contract and the user's role before saving and before applying", async () => {
    const prefs = memoryPreferenceStore();
    const { result } = renderHook(() => useSavedFilters("lots", "stock_lots"), { wrapper: wrap(prefs) });
    expect((await act(() => result.current.save("Big lots", [["qty_pieces", ">=", 100]]))).length).toBe(0);
    await waitFor(() => expect(result.current.active).toBe("Big lots"));
    const kept = result.current.apply(store.stock_lots as never[]);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.every((r: { qty_pieces: number }) => r.qty_pieces >= 100)).toBe(true);
    expect((await act(() => result.current.save("Bad", [["secret_field", "=", 1]]))).map((p) => p.code)).toContain("unknown_field");
    expect((await act(() => result.current.save("Param", [["qty_pieces", ">=", { param: "x" }]]))).map((p) => p.code)).toContain("unknown_param");
    // A filter stored before a change in the contract (or by hand) is listed but not applied.
    await prefs.set({ tenant: "stv-foods", user: "ana" }, "filters:lots", { saved: [{ name: "Old", where: [["gone", "=", 1]] }], active: "Old" });
    const again = renderHook(() => useSavedFilters("lots", "stock_lots"), { wrapper: wrap(prefs) });
    await waitFor(() => expect(again.result.current.saved).toEqual([{ name: "Old", ok: false }]));
    expect(again.result.current.where).toBeUndefined();
    expect(again.result.current.apply([{ id: "1" }])).toEqual([{ id: "1" }]);
  });
});

describe("defaults and display", () => {
  it("keep a typed default per user", async () => {
    const { result } = renderHook(() => useDefault<string>("landing", "month"), { wrapper: wrap(memoryPreferenceStore()) });
    expect(result.current[0]).toBe("month");
    await act(() => result.current[1]("campaigns"));
    expect(result.current[0]).toBe("campaigns");
  });

  it("change Bisque's own chrome: density, text size, motion, and a colour-blind palette for charts", async () => {
    const prefs = memoryPreferenceStore();
    render(
      <>
        <DisplaySettings />
        <BisqueSlot id="month.below-table" context={{ month: "2026-10-01" }} />
      </>,
      { wrapper: wrap(prefs) },
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Density" }), { target: { value: "compact" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Chart colours" }), { target: { value: "colorblind" } });
    await waitFor(() => expect(document.querySelector(".bq-root")!.className).toBe("bq-root bq-compact"));
    expect(COLORBLIND_PALETTE).toHaveLength(8);
  });
});
