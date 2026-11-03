import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Identity } from "@bisque/core";
import { memoryExecutor } from "@bisque/ir";
import { contract, createActions, createHostState, derivedResources, seedStore } from "../../../examples/4caster-fixture/src";
import { BisqueProvider, memoryArtifactStore, useBisque, type IntentOutcome } from "../src";

const ana: Identity = { tenant: "stv-foods", user: "ana", role: "member", locale: "en" };
const draftCall = (i: number) => ({ name: `Clearance ${i}`, type: "discount", productIds: [`p${i}`], keyAccountIds: [], dateFrom: "2026-11-02", dateTo: "2026-12-02", discountPct: 10 });

afterEach(cleanup);

describe("host confirm", () => {
  it("queues a second confirm instead of replacing the first", async () => {
    const host = createHostState(seedStore());
    const outcomes: IntentOutcome[] = [];
    function TwoAtOnce() {
      const b = useBisque();
      const run = (i: number) => b.runIntent({ artifactId: null, acts: ["campaign.draft"], intent: "campaign.draft", calls: [draftCall(i)] }).then((o) => void outcomes.push(o));
      return <button onClick={() => { void run(1); void run(2); }}>Run both</button>;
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
