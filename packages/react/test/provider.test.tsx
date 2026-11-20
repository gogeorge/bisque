import { memo, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Identity } from "@bisque/core";
import { memoryExecutor } from "@bisque/ir";
import type { Draft } from "@bisque/spec";
import { contract, createActions, createHostState, derivedResources, sankeyDraft, seedStore } from "../../../examples/4caster-fixture/src";
import { BisqueProvider, memoryArtifactStore, RevisionConflict, useBisque, type ArtifactStore, type IntentOutcome } from "../src";

const ana: Identity = { tenant: "stv-foods", user: "ana", role: "member", locale: "en" };
const draftCall = (i: number) => ({
  name: `Clearance ${i}`,
  type: "discount",
  productIds: [`p${i}`],
  keyAccountIds: [],
  dateFrom: "2026-11-02",
  dateTo: "2026-12-02",
  discountPct: 10,
});

afterEach(cleanup);

describe("host confirm", () => {
  it("queues a second confirm instead of replacing the first", async () => {
    const host = createHostState(seedStore());
    const outcomes: IntentOutcome[] = [];
    function TwoAtOnce() {
      const b = useBisque();
      const run = (i: number) => b.runIntent({ artifactId: null, acts: ["campaign.draft"], intent: "campaign.draft", calls: [draftCall(i)] }).then((o) => void outcomes.push(o));
      return (
        <button
          type="button"
          onClick={() => {
            void run(1);
            void run(2);
          }}
        >
          Run both
        </button>
      );
    }
    render(
      <BisqueProvider config={contract} executor={memoryExecutor(host.get, derivedResources)} store={memoryArtifactStore()} intents={createActions(host) as never} identity={ana}>
        <TwoAtOnce />
      </BisqueProvider>,
    );
    const before = host.get().campaigns.length;
    fireEvent.click(screen.getByRole("button", { name: "Run both" }));

    // One dialog at a time; the second appears after the first is answered.
    const first = await screen.findByRole("alertdialog");
    expect(screen.getAllByRole("alertdialog")).toHaveLength(1);
    expect(first.textContent).toContain("Clearance 1");
    fireEvent.click(within(first).getByRole("button", { name: "Confirm" }));

    await waitFor(() => expect(screen.getByRole("alertdialog").textContent).toContain("Clearance 2"));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Confirm" }));

    await waitFor(() => expect(outcomes).toHaveLength(2));
    expect(outcomes.every((o) => o.ok)).toBe(true);
    expect(host.get().campaigns.length).toBe(before + 2);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

describe("provider", () => {
  const host = createHostState(seedStore());
  const executor = memoryExecutor(host.get, derivedResources);

  /** Renders a provider and hands back its context once mounted. */
  function mount(store: ArtifactStore, locale = "en") {
    let b!: ReturnType<typeof useBisque>;
    function Grab() {
      b = useBisque();
      return null;
    }
    render(
      <BisqueProvider config={contract} executor={executor} store={store} identity={{ ...ana, locale }}>
        <Grab />
      </BisqueProvider>,
    );
    return () => b;
  }

  it("does not re-render context consumers when the provider re-renders with the same inputs", async () => {
    let renders = 0;
    let hash: string | null = null;
    const Consumer = memo(function Consumer() {
      hash = useBisque().hash;
      renders++;
      return null;
    });
    let bump!: () => void;
    const store = memoryArtifactStore();
    function Host() {
      const [, set] = useState(0);
      bump = () => set((n) => n + 1);
      // A new palette array on every render, as hosts usually write it.
      return (
        <BisqueProvider config={contract} executor={executor} store={store} identity={ana} palette={["#2f7d4f", "#d08a2e"]}>
          <Consumer />
        </BisqueProvider>
      );
    }
    render(<Host />);
    // The contract hash arrives asynchronously after mount, and that one change is meant to reach consumers.
    await waitFor(() => expect(hash).not.toBeNull());
    const settled = renders;
    act(() => bump());
    act(() => bump());
    expect(renders).toBe(settled);
  });

  it("says plainly that a conflicting save was not kept", async () => {
    const store = memoryArtifactStore();
    const b = mount({
      ...store,
      saveRevision: async () => {
        throw new RevisionConflict(undefined);
      },
    });
    await expect(b().apply(sankeyDraft as unknown as Draft, {})).rejects.toThrow(/your version was not saved/);
  });

  it("undoing a visibility change restores the visibility", async () => {
    const store = memoryArtifactStore();
    const b = mount(store);
    const first = await act(async () => b().apply(sankeyDraft as unknown as Draft, {}));
    expect(first.visibility).toBe("private");
    await act(async () => b().setVisibility(first, "workspace"));
    const shared = (await store.get(first.id))!;
    expect(shared.visibility).toBe("workspace");
    await act(async () => b().revert(shared));
    const undone = (await store.get(first.id))!;
    expect(undone.visibility).toBe("private");
    expect(undone.rev).toBe(3);
  });
});

describe("navigation", () => {
  it("calls the host's latest handler with checked arguments, and nothing inherited", async () => {
    const host = createHostState(seedStore());
    const calls: unknown[] = [];
    let answers: boolean[] = [];
    function Nav() {
      const b = useBisque();
      return (
        <button
          type="button"
          onClick={() =>
            (answers = [b.navigate("open.product", { productId: "p1" }), b.navigate("open.product", { productId: 5 }), b.navigate("constructor", {}), b.navigate("toString", {})])
          }
        >
          Go
        </button>
      );
    }
    render(
      <BisqueProvider
        config={contract}
        executor={memoryExecutor(host.get, derivedResources)}
        store={memoryArtifactStore()}
        navigation={{ "open.product": (a: unknown) => void calls.push(a) }}
        identity={ana}
      >
        <Nav />
      </BisqueProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(answers).toEqual([true, false, false, false]);
    expect(calls).toEqual([{ productId: "p1" }]);
  });
});

describe("artifact menu actions", () => {
  it("turn a conflict or a store failure into a toast, and never reject", async () => {
    const host = createHostState(seedStore());
    const inner = memoryArtifactStore();
    const failing: ArtifactStore = {
      ...inner,
      saveRevision: async (a) => {
        throw new RevisionConflict(a);
      },
      archive: async () => {
        throw new Error("the database is read-only");
      },
    };
    const settled: string[] = [];
    function Menu() {
      const b = useBisque();
      const a = { id: "x", rev: 1, owner: "ana", tenant: "stv-foods", visibility: "private", status: "live", draft: sankeyDraft } as never;
      return (
        <button
          type="button"
          onClick={() => {
            b.setVisibility(a, "workspace").then(() => settled.push("share"));
            b.remove(a).then(() => settled.push("remove"));
          }}
        >
          Act
        </button>
      );
    }
    render(
      <BisqueProvider config={contract} executor={memoryExecutor(host.get, derivedResources)} store={failing} identity={ana}>
        <Menu />
      </BisqueProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Act" }));
    await waitFor(() => expect(settled.sort()).toEqual(["remove", "share"]));
    expect(await screen.findByText(/changed elsewhere/)).toBeTruthy();
    expect(await screen.findByText("the database is read-only")).toBeTruthy();
  });
});

describe("signed-in user changes", () => {
  it("makes the conductor client forget its token", async () => {
    const host = createHostState(seedStore());
    let forgotten = 0;
    const conductor = { propose: async () => ({ type: "answer", text: "" }) as never, diagnostics: async () => ({ type: "ok" }) as never, forget: () => void forgotten++ };
    const view = (identity: Identity) => (
      <BisqueProvider config={contract} executor={memoryExecutor(host.get, derivedResources)} store={memoryArtifactStore()} conductor={conductor} identity={identity}>
        <span>x</span>
      </BisqueProvider>
    );
    const { rerender } = render(view(ana));
    rerender(view({ ...ana }));
    expect(forgotten).toBe(0);
    rerender(view({ ...ana, user: "mihai" }));
    rerender(view({ ...ana, user: "mihai", role: "admin" }));
    expect(forgotten).toBe(2);
  });
});
