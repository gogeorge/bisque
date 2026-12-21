import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { signToken, type Identity } from "@bisquejs/core";
import { contractHash, defineBisque, FEATURE_IDS, toManifest } from "@bisquejs/contract";
import { memoryExecutor } from "@bisquejs/ir";
import { createConductorApp, memoryRegistry, memoryUsage, ScriptedProvider, toolUse, type ModelBlock } from "@bisquejs/conductor";
import { contract, createActions, createHostState, demoBrain, derivedResources, seedStore, DEMO_TODAY } from "../../../examples/4caster-fixture/src";
import { BisqueNav, BisquePage, BisqueProvider, BisqueSlot, httpConductorClient, memoryArtifactStore } from "../src";

const SECRET = "sk_test_4caster";
const ORIGIN = "http://localhost:5173";
const ana: Identity = { tenant: "stv-foods", user: "ana", role: "member", locale: "en", name: "Ana" };

async function setup(c: typeof contract = contract) {
  const host = createHostState(seedStore({ today: DEMO_TODAY }));
  const executor = memoryExecutor(host.get, derivedResources, { subscribe: host.subscribe });
  const model = new ScriptedProvider((req): ModelBlock[] => {
    const turn = demoBrain(req.messages as never);
    return "text" in turn ? [{ type: "text", text: turn.text }] : [toolUse(turn.tool, turn.input)];
  });
  const app = createConductorApp({ registry: memoryRegistry([{ app: "4caster", secretKey: SECRET, allowedOrigins: [ORIGIN] }]), model, usage: memoryUsage() });
  const manifest = toManifest(c);
  await app.request("/v1/apps/4caster/contracts", {
    method: "POST",
    headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" },
    body: JSON.stringify({ manifest, review: { contractHash: await contractHash(manifest), signer: "dev", signedAt: DEMO_TODAY } }),
  });
  const outbound: { url: string; body: string }[] = [];
  const conductor = httpConductorClient({
    url: "http://conductor.test",
    tokenUrl: "/api/bisque/token",
    fetch: async (url, init) => {
      if (url === "/api/bisque/token") {
        const token = await signToken({ app: "4caster", tenant: ana.tenant, sub: ana.user, role: ana.role }, SECRET);
        return new Response(JSON.stringify({ token, expiresAt: Date.now() + 900_000 }));
      }
      outbound.push({ url: String(url), body: String(init?.body ?? "") });
      return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), origin: ORIGIN } });
    },
  });
  const store = memoryArtifactStore();
  const openProduct = vi.fn();

  function Shell() {
    const [page, setPage] = useState<string | null>(null);
    return (
      <BisqueProvider
        config={c}
        executor={executor}
        store={store}
        conductor={conductor}
        intents={createActions(host) as never}
        navigation={{ "open.product": openProduct }}
        identity={ana}
        today={DEMO_TODAY}
        page="/"
      >
        <nav aria-label="sidebar">
          <BisqueNav slot="nav.primary" current={page} onSelect={setPage} />
        </nav>
        {page ? <BisquePage slot="nav.primary" id={page} /> : <BisqueSlot id="month.below-table" context={{ month: "2026-10-01" }} />}
      </BisqueProvider>
    );
  }
  const view = render(<Shell />);
  return { host, store, outbound, model, openProduct, view };
}

async function ask(prompt: string) {
  const box = await screen.findByLabelText("Describe a view or a tool…");
  fireEvent.change(box, { target: { value: prompt } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
}

beforeEach(() => vi.useRealTimers());
afterEach(cleanup);

describe("Flow A: a view below the month table", () => {
  it("proposes, previews on local data, sends only bucketed diagnostics, and saves on Apply", async () => {
    const { store, outbound, view, host } = await setup();
    expect(await screen.findByRole("button", { name: "Orders by key account" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Add a view/ }));
    await ask("show each product's % of sales by key account as a sankey");

    const card = (await screen.findByText("Sales flow: key account → product")).closest(".bq-proposal") as HTMLElement;
    // Describer text comes from code, not the model (Invariant 4).
    expect(card.textContent).toContain("Sum of sales value");
    expect(card.textContent).toContain("Click an item to open the product's detail panel");
    // Preview renders the Sankey from data in this browser.
    await waitFor(() => expect(card.querySelector(".bq-preview svg path")).toBeTruthy());
    // Exactly one diagnostics round, and it carries buckets, not values.
    await waitFor(() => expect(outbound.some((o) => o.url.includes("/diagnostics"))).toBe(true));
    const diag = JSON.parse(outbound.find((o) => o.url.includes("/diagnostics"))!.body);
    expect(diag.rows).toMatch(/^(0|1|2-12|13-50|>50)$/);

    // Custody (P1): no product name, note or price ever left the page.
    const s = host.get();
    const secrets = [...s.products.map((p) => p.name), ...s.notes.map((n) => n.body)];
    for (const o of outbound) for (const sec of secrets) expect(o.body).not.toContain(sec);

    fireEvent.click(within(card).getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(view.container.querySelector("[data-bisque-artifact]")).toBeTruthy());
    expect(screen.queryByRole("dialog")).toBeNull();
    const saved = await store.list({ tenant: "stv-foods", user: "ana" });
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ rev: 1, visibility: "private", draft: { placement: { slot: "month.below-table" } } });
    expect(await screen.findByText(/Added: Sales flow/)).toBeTruthy();
  });

  it("refines the open proposal and shows what changed", async () => {
    await setup();
    fireEvent.click(await screen.findByRole("button", { name: /Add a view/ }));
    await ask("sankey of sales by key account");
    await screen.findByText("Sales flow: key account → product");
    await ask("only Metro and TABAC, in pieces");
    const card = (await screen.findByText("Pieces flow: Metro and TABAC → product")).closest(".bq-proposal") as HTMLElement;
    expect(card.textContent).toContain("Measure: sales value (RON) → pieces");
    expect(card.textContent).toMatch(/Filter: \+/);
  });

  it("explains a limit and offers the nearest option", async () => {
    await setup();
    fireEvent.click(await screen.findByRole("button", { name: /Add a view/ }));
    await ask("email me expiring lots every Monday");
    expect(await screen.findByText(/Not available here/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Nearest option/ })).toBeTruthy();
  });
});

describe("Flow B: a page that writes through a declared intent", () => {
  it("creates drafts in one host confirm, then undoes them", async () => {
    const { host } = await setup();
    fireEvent.click(await screen.findByRole("button", { name: /Add a view/ }));
    await ask("expiring lots with a discount, then create campaign drafts");
    const card = (await screen.findByText("Expiring lots → campaign drafts")).closest(".bq-proposal") as HTMLElement;
    expect(card.textContent).toContain("Create campaign draft for each selected row (asks you first)");
    // Actions are off in the preview.
    await waitFor(() => expect(within(card).getByRole("button", { name: /Create drafts/ })).toHaveProperty("disabled", true));
    fireEvent.click(within(card).getByRole("button", { name: "Apply" }));

    const sidebar = screen.getByRole("navigation", { name: "sidebar" });
    fireEvent.click(await within(sidebar).findByRole("button", { name: "Expiring → drafts" }));
    const run = await screen.findByRole("button", { name: /Create drafts \(\d+\)/ });
    const n = Number(/\((\d+)\)/.exec(run.textContent!)![1]);
    expect(n).toBeGreaterThan(0);
    const before = host.get().campaigns.length;
    fireEvent.click(run);

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("Create campaign draft");
    expect(dialog.textContent).toContain("10%");
    expect(host.get().campaigns.length).toBe(before);
    fireEvent.click(within(dialog).getByRole("button", { name: `Create campaign draft × ${n}` }));
    await waitFor(() => expect(host.get().campaigns.length).toBe(before + n));
    expect(host.get().audit_log.filter((a) => a.table_name === "campaigns" && a.artifact_id).length).toBe(n);

    const toast = await screen.findByText(new RegExp(`Create campaign draft × ${n}`));
    fireEvent.click(within(toast.parentElement!).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(host.get().campaigns.length).toBe(before));
  });
});

describe("Bisque Turbo: code that runs in the sandbox", () => {
  const shadowText = (root: ParentNode) => {
    const host = root.querySelector(".bq-turbo-host") as HTMLElement | null;
    return host?.shadowRoot?.textContent ?? "";
  };

  it("proposes code when Turbo is on, previews it on local data, keeps custody, and saves it", async () => {
    const { store, outbound, view, host } = await setup();
    fireEvent.click(await screen.findByRole("button", { name: /Add a view/ }));
    // Off until the user types /turbo; the command itself never reaches the conductor.
    expect(await screen.findByText("Type /turbo to let me write code")).toBeTruthy();
    await ask("/turbo");
    expect(await screen.findByText(/Turbo is on for this chat/)).toBeTruthy();
    expect(outbound.some((o) => o.url.endsWith("/propose"))).toBe(false);
    expect(document.querySelector('[data-bisque-turbo="on"]')).toBeTruthy();
    await ask("a product leaderboard I can search and click");
    const card = (await screen.findByText("Product leaderboard")).closest(".bq-proposal") as HTMLElement;
    expect(card.textContent).toContain("Custom code (Bisque Turbo)");
    expect(card.textContent).toContain("Add note");
    // The code ran on this browser's data and drew into its shadow root.
    const s = host.get();
    const top = s.products.map((p) => p.name);
    await waitFor(() => expect(top.some((n) => shadowText(card).includes(n.slice(0, 15)))).toBe(true));
    // The request said Turbo; one code diagnostics round went back, shape only.
    const req = JSON.parse(outbound.find((o) => o.url.endsWith("/propose"))!.body);
    expect(req.turbo).toBe(true);
    await waitFor(() => expect(outbound.some((o) => o.url.includes("/diagnostics"))).toBe(true));
    const diag = JSON.parse(outbound.find((o) => o.url.includes("/diagnostics"))!.body);
    expect(diag).toMatchObject({ kind: "code", rows: expect.stringMatching(/^(0|1|2-12|13-50|>50)$/) });
    expect(diag.error).toBeUndefined();
    // Custody (P1): no product name left the page.
    for (const o of outbound) for (const name of top) expect(o.body).not.toContain(name);

    fireEvent.click(within(card).getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(view.container.querySelector("[data-bisque-artifact]")).toBeTruthy());
    const saved = await store.list({ tenant: "stv-foods", user: "ana" });
    expect(saved[0].draft).toMatchObject({ kind: "code", manifest: { reads: ["sales", "products"], acts: ["note.add"] } });
    const art = view.container.querySelector("[data-bisque-artifact]") as HTMLElement;
    expect(art.textContent).toContain("Turbo · code");
    await waitFor(() => expect(top.some((n) => shadowText(art).includes(n.slice(0, 15)))).toBe(true));

    // Clicking a bar changes the code's own state (no gesture needed to redraw)…
    const root = (art.querySelector(".bq-turbo-host") as HTMLElement).shadowRoot!;
    fireEvent.click(root.querySelector("g.row") as Element);
    await waitFor(() => expect(root.querySelector(".detail")).toBeTruthy());
    // …but a write needs a real person: a scripted submit is refused, and nothing is written.
    const note = root.querySelector(".detail input") as HTMLInputElement;
    fireEvent.input(note, { target: { value: "check stock" } });
    fireEvent.submit(root.querySelector(".detail form") as HTMLFormElement);
    await waitFor(() => expect(root.textContent).toContain("changes run only when the user clicks or submits something"));
    expect(host.get().notes).toHaveLength(0);
  });

  it("needs no /turbo once the app moves every feature to main: code for everyone, and the toggle is gone", async () => {
    const allMain = defineBisque({ ...contract, features: Object.fromEntries(FEATURE_IDS.map((f) => [f, "main" as const])) });
    const { outbound, view } = await setup(allMain);
    fireEvent.click(await screen.findByRole("button", { name: /Add a view/ }));
    await ask("a product leaderboard");
    const card = (await screen.findByText("Product leaderboard")).closest(".bq-proposal") as HTMLElement;
    expect(card.textContent).toContain("Code");
    expect(screen.queryByText("Type /turbo to let me write code")).toBeNull();
    expect(document.querySelector('[data-bisque-turbo="on"], [data-bisque-turbo="off"]')).toBeNull();
    const req = JSON.parse(outbound.find((o) => o.url.endsWith("/propose"))!.body);
    expect(req.turbo).toBeUndefined();
    await ask("/turbo");
    expect(await screen.findByText(/no need for \/turbo here/)).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(view.container.querySelector("[data-bisque-artifact]")).toBeTruthy());
    const art = view.container.querySelector("[data-bisque-artifact]") as HTMLElement;
    expect(art.querySelector(".bq-badge")?.textContent).toBe("Code");
  });

  it("turns off with /turbo off, and /turbo with a request turns on and asks at once", async () => {
    const { outbound } = await setup();
    fireEvent.click(await screen.findByRole("button", { name: /Add a view/ }));
    await ask("/turbo");
    await screen.findByText(/Turbo is on for this chat/);
    await ask("/TURBO off");
    expect(await screen.findByText(/Turbo is off/)).toBeTruthy();
    expect(outbound.filter((o) => o.url.endsWith("/propose"))).toHaveLength(0);
    await ask("/turbo a product leaderboard");
    await screen.findByText("Product leaderboard");
    const req = JSON.parse(outbound.find((o) => o.url.endsWith("/propose"))!.body);
    expect(req).toMatchObject({ turbo: true, prompt: "a product leaderboard" });
  });

  it("shows the code on request and keeps spec-only menu items off", async () => {
    const { view } = await setup();
    fireEvent.click(await screen.findByRole("button", { name: /Add a view/ }));
    await ask("/turbo leaderboard");
    const card = (await screen.findByText("Product leaderboard")).closest(".bq-proposal") as HTMLElement;
    fireEvent.click(within(card).getByRole("button", { name: "Show the code" }));
    expect(card.querySelector("pre.bq-code")?.textContent).toContain("bisque.app(");
    fireEvent.click(within(card).getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(view.container.querySelector("[data-bisque-artifact]")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Artifact menu" }));
    const items = screen.getAllByRole("menuitem").map((b) => b.textContent);
    expect(items).toContain("Show the code");
    expect(items.some((x) => x?.startsWith("Send me this every Monday"))).toBe(false);
    expect(items).not.toContain("Print");
  });
});
