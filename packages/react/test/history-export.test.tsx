import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Identity } from "@bisque/core";
import { memoryExecutor } from "@bisque/ir";
import type { Artifact, Draft } from "@bisque/spec";
import { contract, DEMO_TODAY, derivedResources, seedStore } from "../../../examples/4caster-fixture/src";
import { BisqueProvider, BisqueSlot, csvCell, memoryArtifactStore, memoryPreferenceStore, toCsv } from "../src";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("CSV", () => {
  it("neutralises cells a spreadsheet would run as formulas, and quotes what needs it", () => {
    expect(['=HYPERLINK("http://x")', "+1", "-2+3", "@SUM(A1)", "\tx"].map(csvCell)).toEqual(['"\'=HYPERLINK(""http://x"")"', "'+1", "'-2+3", "'@SUM(A1)", "'\tx"]);
    expect([-5, 3.5, null, true, "a,b", 'say "hi"', "two\nlines"].map(csvCell)).toEqual(["-5", "3.5", "", "true", '"a,b"', '"say ""hi"""', '"two\nlines"']);
    expect(
      toCsv(
        [{ a: 1, b: "=x" }],
        [
          { key: "a", label: "A" },
          { key: "b", label: "B" },
        ],
      ),
    ).toBe("A,B\r\n1,'=x\r\n");
  });
});

const ana: Identity = { tenant: "stv-foods", user: "ana", role: "member", locale: "en" };
const kpi = (title: string): Draft =>
  ({
    kind: "spec",
    body: { component: "kpi", title: { en: title }, data: { scan: "sales", measures: [{ count: "*", as: "n" }], limit: 1 }, encode: { value: "n" } },
    manifest: { reads: ["sales"], acts: [] },
    placement: { slot: "month.below-table" },
  }) as unknown as Draft;

async function mount(revisions: string[], owner = "ana") {
  const store = memoryArtifactStore();
  let a = await store.saveRevision(
    {
      id: "v1",
      rev: 0,
      tenant: "stv-foods",
      owner,
      visibility: "workspace",
      status: "live",
      draft: kpi(revisions[0]),
      contractVersion: "1",
      format: 1,
      createdAt: "2026-11-01",
      updatedAt: "2026-11-01T10:00:00Z",
      updatedBy: owner,
    } as Artifact,
    null,
  );
  for (const t of revisions.slice(1)) a = await store.saveRevision({ ...a, draft: kpi(t) }, a.rev);
  render(
    <BisqueProvider
      config={contract}
      executor={memoryExecutor(() => seedStore({ today: DEMO_TODAY }), derivedResources)}
      store={store}
      identity={ana}
      preferences={memoryPreferenceStore()}
    >
      <BisqueSlot id="month.below-table" context={{ month: "2026-10-01" }} />
    </BisqueProvider>,
  );
  return store;
}
const menu = async (title: string, item: string) => {
  const card = (await screen.findByText(title)).closest("section")!;
  fireEvent.click(within(card).getByRole("button", { name: "Artifact menu" }));
  fireEvent.click(within(card).getByRole("menuitem", { name: item }));
  return card;
};

describe("version history", () => {
  it("lists every revision and restores an old one as a new revision", async () => {
    const store = await mount(["First", "Second", "Third"]);
    const card = await menu("Third", "Version history…");
    const list = await within(card).findByRole("region", { name: "Version history…" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((li) => li.textContent?.split("·")[0].trim()),
    ).toEqual(["Version 3 (current)", "Version 2", "Version 1"]);
    fireEvent.click(within(list).getAllByRole("button", { name: "Restore" })[1]);
    expect(await screen.findByRole("heading", { name: "First" })).toBeTruthy();
    const [a] = await store.list({ tenant: "stv-foods", user: "ana" });
    expect(a.rev).toBe(4);
    expect((await store.history("v1")).map((r) => r.draft.body.title.en)).toEqual(["First", "Second", "Third", "First"]);
  });

  it("is only offered on the user's own views", async () => {
    await mount(["Theirs"], "mihai");
    const card = (await screen.findByText("Theirs")).closest("section")!;
    fireEvent.click(within(card).getByRole("button", { name: "Artifact menu" }));
    expect(within(card).queryByRole("menuitem", { name: "Version history…" })).toBeNull();
  });
});

describe("downloads", () => {
  it("save the rows shown as CSV, from the browser", async () => {
    const blobs: Blob[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((b) => {
      blobs.push(b as Blob);
      return "blob:x";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    await mount(["Lines"]);
    const card = (await screen.findByText("Lines")).closest("section")!;
    await waitFor(() => expect(card.querySelector(".bq-kpi")).toBeTruthy());
    await menu("Lines", "Download CSV");
    expect(click).toHaveBeenCalled();
    // A byte-order mark first, so spreadsheets read the file as UTF-8 (Blob.text() drops it when decoding).
    const bytes = new Uint8Array(await blobs[0].arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(await blobs[0].text()).toMatch(/^n\r\n\d+\r\n$/);
  });
});
