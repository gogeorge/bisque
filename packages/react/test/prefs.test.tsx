import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Identity } from "@bisque/core";
import { memoryExecutor } from "@bisque/ir";
import type { Artifact, Draft } from "@bisque/spec";
import { contract, DEMO_TODAY, derivedResources, seedStore } from "../../../examples/4caster-fixture/src";
import { BisqueProvider, BisqueSlot, localStoragePreferenceStore, memoryArtifactStore, memoryPreferenceStore, type PreferenceStore, readPreference } from "../src";

afterEach(cleanup);
beforeEach(() => localStorage.clear());

const ana: Identity = { tenant: "stv-foods", user: "ana", role: "member", locale: "en" };
const scope = { tenant: "stv-foods", user: "ana" };

describe("preference store", () => {
  it("checks values when written, and falls back to defaults on read", async () => {
    const s = memoryPreferenceStore();
    await s.set(scope, "layout:home", { order: ["a"], narrow: [], collapsed: [], pinned: [] });
    expect(readPreference("layout", await s.get(scope, "layout:home")).order).toEqual(["a"]);
    await expect(s.set(scope, "layout:home", { order: "a" })).rejects.toThrow();
    await expect(s.set(scope, "secrets", { x: 1 })).rejects.toThrow(/unknown preference/);
    await expect(s.set(scope, "display", { density: "tiny" })).rejects.toThrow();
    expect(readPreference("display", { density: "tiny", text: "large" })).toEqual({ density: "comfortable", text: "normal", motion: "full", palette: "host" });
  });

  it("keeps each user's settings apart, and survives a new store in the same browser", async () => {
    const a = localStoragePreferenceStore();
    await a.set(scope, "display", { text: "large" });
    expect(readPreference("display", await localStoragePreferenceStore().get(scope, "display")).text).toBe("large");
    expect(await a.get({ tenant: "stv-foods", user: "mihai" }, "display")).toBeUndefined();
    localStorage.setItem("bisque.prefs.stv-foods.ana.display", "{not json");
    expect(readPreference("display", await localStoragePreferenceStore().get(scope, "display")).text).toBe("normal");
  });
});

const kpi = (title: string): Draft =>
  ({
    kind: "spec",
    body: { component: "kpi", title: { en: title }, data: { scan: "sales", measures: [{ count: "*", as: "n" }], limit: 1 }, encode: { value: "n" } },
    manifest: { reads: ["sales"], acts: [] },
    placement: { slot: "month.below-table" },
  }) as unknown as Draft;
const artifact = (title: string, i: number): Artifact =>
  ({
    id: `v${i}`,
    rev: 0,
    tenant: "stv-foods",
    owner: i === 3 ? "mihai" : "ana",
    visibility: "workspace",
    status: "live",
    draft: kpi(title),
    contractVersion: "1",
    format: 1,
    createdAt: `2026-11-0${i}`,
    updatedAt: "",
    updatedBy: "ana",
  }) as Artifact;

async function mount(prefs: PreferenceStore = memoryPreferenceStore()) {
  const store = memoryArtifactStore();
  for (const [i, t] of ["One", "Two", "Three"].entries()) await store.saveRevision(artifact(t, i + 1), null);
  render(
    <BisqueProvider config={contract} executor={memoryExecutor(() => seedStore({ today: DEMO_TODAY }), derivedResources)} store={store} identity={ana} preferences={prefs}>
      <BisqueSlot id="month.below-table" context={{ month: "2026-10-01" }} />
    </BisqueProvider>,
  );
  await screen.findByText("Three");
  return { store, prefs };
}
const titles = () => [...document.querySelectorAll(".bq-card-title")].map((h) => h.textContent);
const act = (title: string, item: string) => {
  const card = screen.getByText(title).closest("section")!;
  fireEvent.click(within(card).getByRole("button", { name: "Artifact menu" }));
  fireEvent.click(within(card).getByRole("menuitem", { name: item }));
};

describe("arranging views", () => {
  it("moves, pins, narrows and folds for this user only, without saving the views", async () => {
    const { store, prefs } = await mount();
    expect(titles()).toEqual(["One", "Two", "Three"]);
    act("Three", "Move up");
    await waitFor(() => expect(titles()).toEqual(["One", "Three", "Two"]));
    act("Two", "Pin to top");
    await waitFor(() => expect(titles()).toEqual(["Two", "One", "Three"]));
    // A pinned view only moves among pinned ones.
    const pinnedCard = screen.getByText("Two").closest("section")!;
    fireEvent.click(within(pinnedCard).getByRole("button", { name: "Artifact menu" }));
    expect(within(pinnedCard).queryByRole("menuitem", { name: "Move down" })).toBeNull();
    fireEvent.click(within(pinnedCard).getByRole("button", { name: "Artifact menu" }));
    act("One", "Half width");
    await waitFor(() => expect(screen.getByText("One").closest("section")!.className).toContain("bq-narrow"));
    fireEvent.click(within(screen.getByText("Three").closest("section")!).getByRole("button", { name: "Fold" }));
    await waitFor(() => expect(screen.getByText("Three").closest("section")!.querySelector(".bq-kpi")).toBeNull());
    // The artifacts themselves are untouched: arrangement is a preference, not a revision.
    expect((await store.list({ tenant: "stv-foods", user: "ana" })).map((a) => a.rev)).toEqual([1, 1, 1]);
    expect(readPreference("layout", await prefs.get(scope, "layout:month.below-table"))).toMatchObject({ pinned: ["v2"], narrow: ["v1"], collapsed: ["v3"] });
    expect(await prefs.get({ tenant: "stv-foods", user: "mihai" }, "layout:month.below-table")).toBeUndefined();
  });

  it("keeps the arrangement across a reload", async () => {
    const prefs = memoryPreferenceStore();
    await prefs.set(scope, "layout:month.below-table", { order: ["v3", "v1", "v2"], narrow: [], collapsed: [], pinned: [] });
    await mount(prefs);
    await waitFor(() => expect(titles()).toEqual(["Three", "One", "Two"]));
  });
});
