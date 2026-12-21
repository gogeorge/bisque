import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Identity } from "@bisquejs/core";
import { defineBisque, z } from "@bisquejs/contract";
import { memoryExecutor } from "@bisquejs/ir";
import type { Artifact, CodeDraft } from "@bisquejs/spec";
import {
  BisqueCommandPalette,
  BisqueProvider,
  changedLines,
  commandCombo,
  createIntentRunner,
  memoryArtifactStore,
  useBisque,
  useBisqueHook,
  useBisqueLayout,
  type ConfirmRequest,
  type TurboPolicy,
} from "../src";

const contract = defineBisque({
  app: "shop",
  resources: { items: { fields: { id: z.string(), name: z.string(), stock: z.number() } } },
  intents: {
    "item.restock": { args: z.object({ id: z.string() }), policy: "confirm", label: "Restock" },
    "item.flag": { args: z.object({ id: z.string() }), policy: "toast-undo", label: "Flag" },
  },
  context: { item: { type: z.enum(["a", "b", "c"]), pages: ["*"], label: "Item" } },
  slots: { main: { accepts: ["spec", "code"], context: ["item"] } },
  extensionPoints: {
    "items.status": { row: "Item", returns: "tone: ok | warn | bad", label: "Stock status", fields: { id: "string", stock: "number" } },
  },
  layouts: { home: { label: "Home", sections: { list: { label: "List", required: true }, chart: { label: "Chart" }, notes: { label: "Notes" } } } },
});
const data = { items: [{ id: "a", name: "Apples", stock: 1 }] };
const ana: Identity = { tenant: "t1", user: "ana", role: "member", locale: "en", name: "Ana" };
const ROWS = [
  { id: "a", stock: 1, name: "secret name" },
  { id: "b", stock: 5, name: "x" },
  { id: "c", stock: 20, name: "y" },
];

const source = `
bisque.app({
  hooks: {
    "items.status": {
      label: "Status",
      value: function (r) { return r.name ? "leak" : r.stock < 3 ? "bad" : r.stock < 10 ? "warn" : "purple"; },
    },
  },
  layout: { home: function () { return { order: ["notes", "zz", "list"], hidden: ["list", "chart"], labels: { notes: "My notes", list: "<b>" } }; } },
  commands: {
    plan: { label: "Flag and restock", keys: "mod+shift+e", run: function () { return bisque.actAll([{ intent: "item.flag", args: { id: "a" } }, { intent: "item.restock", args: { id: "a" } }]); } },
    pick: { label: "Pick item b", run: function () { bisque.emit("item", "b"); bisque.emit("item", "nope"); bisque.store.set("picked", "b"); } },
    show: { label: "Open the panel", run: function () { bisque.open(); } },
    steal: { label: "Steal copy", keys: "mod+c", run: function () {} },
  },
  view: function () { return h("p", null, "Picked " + (bisque.store.get("picked") || "none")); },
});`;

const draft: CodeDraft = {
  kind: "code",
  title: { en: "Stock helper" },
  source,
  manifest: { reads: [], acts: ["item.flag", "item.restock"], provides: { hooks: ["items.status"], layouts: ["home"], context: ["item"] } },
  placement: { slot: "@addon", label: { en: "Stock helper" } },
};

const artifact = (over: Partial<Artifact> = {}): Artifact => ({
  id: "addon1",
  rev: 0,
  tenant: "t1",
  owner: "ana",
  visibility: "private",
  status: "live",
  draft,
  contractVersion: "1",
  format: 1,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
  updatedBy: "ana",
  ...over,
});

function Table() {
  const cols = useBisqueHook("items.status", ROWS);
  return <div data-testid="hook">{cols.map((c) => `${c.label}=${c.values.map((v) => String(v)).join(",")}`).join(";")}</div>;
}
function Home() {
  const l = useBisqueLayout("home");
  const order = l ? l.order.filter((x) => !l.hidden.includes(x)) : ["list", "chart", "notes"];
  return <div data-testid="layout">{order.map((x) => l?.labels[x] ?? x).join(",")}</div>;
}
function Emitted() {
  const b = useBisque();
  return <div data-testid="emitted">{String(b.emitted.item ?? "-")}</div>;
}

async function setup(policy?: TurboPolicy) {
  const store = memoryArtifactStore();
  await store.saveRevision(artifact(), null);
  const calls: string[] = [];
  const intents = {
    "item.restock": async (a: { id: string }) => void calls.push(`restock ${a.id}`),
    "item.flag": async (a: { id: string }) => void calls.push(`flag ${a.id}`),
  };
  render(
    <BisqueProvider config={contract} executor={memoryExecutor(() => data)} store={store} intents={intents as never} identity={ana} today="2026-12-21" turboPolicy={policy}>
      <Table />
      <Home />
      <Emitted />
      <BisqueCommandPalette />
    </BisqueProvider>,
  );
  return { store, calls };
}

const palette = async () => {
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  return screen.findByRole("dialog", { name: "Commands" });
};

afterEach(cleanup);

describe("add-ons (code across the app)", () => {
  it("fills the host's extension point with checked values, from declared fields only", async () => {
    await setup();
    // "leak" would show if the code had seen the name field; "purple" is not one of the point's words.
    await waitFor(() => expect(screen.getByTestId("hook").textContent).toBe("Status=bad,warn,null"));
  });

  it("rearranges a host layout within the contract's rules", async () => {
    await setup();
    // Unknown "zz" dropped, the required list stays, the unsafe label is refused.
    await waitFor(() => expect(screen.getByTestId("layout").textContent).toBe("My notes,list"));
  });

  it("offers commands in the palette; a command emits declared context, remembers, and opens its view in a host dialog", async () => {
    const { store } = await setup();
    await waitFor(() => expect(screen.getByTestId("hook").textContent).not.toBe(""));
    const list = await palette();
    expect(list.textContent).toContain("Flag and restock");
    expect(list.textContent).toContain("mod+shift+e");
    fireEvent.click(screen.getByText("Pick item b"));
    await waitFor(() => expect(screen.getByTestId("emitted").textContent).toBe("b"));
    await waitFor(async () => expect(await store.getMemory?.("addon1", "ana")).toEqual({ picked: "b" }));
    await palette();
    fireEvent.click(screen.getByText("Open the panel"));
    const dialog = await screen.findByRole("dialog", { name: /Stock helper/ });
    expect(dialog.textContent).toContain("Turbo · code");
    await waitFor(() => expect((dialog.querySelector(".bq-turbo-host") as HTMLElement).shadowRoot?.textContent).toContain("Picked b"));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: /Stock helper/ })).toBeNull();
  });

  it("runs a command's own shortcut as a plan under one confirm; reserved keys stay the host's", async () => {
    const { calls } = await setup();
    await waitFor(() => expect(screen.getByTestId("hook").textContent).not.toBe(""));
    fireEvent.keyDown(window, { key: "c", ctrlKey: true });
    fireEvent.keyDown(window, { key: "e", ctrlKey: true, shiftKey: true });
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm.textContent).toContain("Confirm 2 changes");
    expect(confirm.textContent).toMatch(/Flag[\s\S]*Restock/);
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Do all" }));
    await waitFor(() => expect(calls).toEqual(["flag a", "restock a"]));
    expect(await screen.findByText("2 changes done ✓")).toBeTruthy();
  });

  it("follows the admin policy: add-ons off, blocked artifacts, a daily write budget", async () => {
    await setup({ addons: false });
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.getByTestId("hook").textContent).toBe("");
    cleanup();
    await setup({ blocked: ["addon1"] });
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.getByTestId("layout").textContent).toBe("list,chart,notes");
    cleanup();
    const { calls } = await setup({ writesPerDay: 1 });
    await waitFor(() => expect(screen.getByTestId("hook").textContent).not.toBe(""));
    fireEvent.keyDown(window, { key: "e", ctrlKey: true, shiftKey: true });
    fireEvent.click(await screen.findByRole("button", { name: "Do all" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    fireEvent.keyDown(window, { key: "e", ctrlKey: true, shiftKey: true });
    expect(await screen.findByText(/as many changes as it may today/)).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("asks the admin before code is shared with the workspace", async () => {
    const store = memoryArtifactStore();
    const saved = await store.saveRevision(artifact({ id: "c1", draft: { ...draft, placement: { slot: "main" } } }), null);
    const approveShare = vi.fn(async () => false);
    let share: (() => Promise<void>) | null = null;
    function Sharer() {
      const b = useBisque();
      share = () => b.setVisibility(saved, "workspace");
      return null;
    }
    render(
      <BisqueProvider config={contract} executor={memoryExecutor(() => data)} store={store} identity={ana} turboPolicy={{ approveShare }}>
        <Sharer />
      </BisqueProvider>,
    );
    await act(async () => share?.());
    expect(approveShare).toHaveBeenCalledOnce();
    expect((await store.get("c1"))?.visibility).toBe("private");
    expect(await screen.findByText("Sharing this code view was not approved")).toBeTruthy();
  });
});

describe("plans, memory and helpers", () => {
  it("checks every step before one confirm, and stops at the first failure with undo", async () => {
    const asked: ConfirmRequest[] = [];
    const undo = vi.fn();
    const run = createIntentRunner({
      contract,
      manifest: (await import("@bisquejs/contract")).toManifest(contract),
      handlers: {
        "item.flag": async () => ({ undo }),
        "item.restock": async () => {
          throw new Error("out of stock");
        },
      },
      identity: () => ana,
      confirm: async (r) => {
        asked.push(r);
        return true;
      },
    });
    const acts = ["item.flag", "item.restock"];
    const bad = await run.plan({
      artifactId: "x",
      acts,
      steps: [
        { intent: "item.flag", calls: [{ id: "a" }] },
        { intent: "item.restock", calls: [{ id: 3 }] },
      ],
    });
    expect(bad).toMatchObject({ ok: false, error: "args" });
    expect(asked).toHaveLength(0);
    const out = await run.plan({
      artifactId: "x",
      acts,
      steps: [
        { intent: "item.flag", calls: [{ id: "a" }] },
        { intent: "item.restock", calls: [{ id: "a" }] },
      ],
    });
    expect(asked[0].steps?.map((s) => s.label)).toEqual(["Flag", "Restock"]);
    expect(out).toMatchObject({ ok: false, error: "failed", message: "out of stock (step 2 of 2)" });
    await (out as { undo?: () => Promise<void> }).undo?.();
    expect(undo).toHaveBeenCalledOnce();
    expect((await run.plan({ artifactId: "x", acts, steps: [] })).ok).toBe(false);
  });

  it("keeps memory per artifact and user in the store, outside revisions", async () => {
    const store = memoryArtifactStore();
    await store.setMemory?.("a1", "ana", { n: 1 });
    expect(await store.getMemory?.("a1", "ana")).toEqual({ n: 1 });
    expect(await store.getMemory?.("a1", "bob")).toBeUndefined();
    await store.setMemory?.("a1", "ana", {});
    expect(await store.getMemory?.("a1", "ana")).toBeUndefined();
    expect(await store.history("a1")).toEqual([]);
  });

  it("counts changed lines and keeps command shortcuts off reserved keys", () => {
    expect(changedLines("a\nb\nc", "a\nB\nc\nd")).toBe(3);
    expect(changedLines("same", "same")).toBe(0);
    expect(commandCombo("mod+shift+r")).toMatchObject({ mod: true, shift: true, key: "r" });
    expect(commandCombo("mod+c")).toBeNull();
    expect(commandCombo("x")).toBeNull();
    expect(commandCombo("alt+escape")).toBeNull();
  });
});
