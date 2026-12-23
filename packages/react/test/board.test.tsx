import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { signToken, type Identity } from "@bisquejs/core";
import { contractHash, toManifest } from "@bisquejs/contract";
import { memoryExecutor } from "@bisquejs/ir";
import { createConductorApp, memoryRegistry, memoryUsage, ScriptedProvider, toolUse, type ModelBlock } from "@bisquejs/conductor";
import type { Draft } from "@bisquejs/spec";
import { contract, createHostState, demoBrain, derivedResources, seedStore, DEMO_TODAY } from "../../../examples/4caster-fixture/src";
import { cfoDraft, financeContract, seedFinance, FINANCE_TODAY, LOSS_MONTH } from "../../../examples/finance-fixture/src";
import { ArtifactBody, BisqueNav, BisquePage, BisqueProvider, httpConductorClient, memoryArtifactStore } from "../src";

const SECRET = "sk_test_4caster";
const ORIGIN = "http://localhost:5173";
const ana: Identity = { tenant: "stv-foods", user: "ana", role: "member", locale: "en", name: "Ana" };

afterEach(cleanup);

async function authoring() {
  const host = createHostState(seedStore({ today: DEMO_TODAY }));
  const executor = memoryExecutor(host.get, derivedResources, { subscribe: host.subscribe });
  const model = new ScriptedProvider((req): ModelBlock[] => {
    const turn = demoBrain(req.messages as never);
    return "text" in turn ? [{ type: "text", text: turn.text }] : [toolUse(turn.tool, turn.input)];
  });
  const app = createConductorApp({ registry: memoryRegistry([{ app: "4caster", secretKey: SECRET, allowedOrigins: [ORIGIN] }]), model, usage: memoryUsage() });
  const manifest = toManifest(contract);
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
  function Shell() {
    const [page, setPage] = useState<string | null>(null);
    return (
      <BisqueProvider config={contract} executor={executor} store={store} conductor={conductor} identity={ana} today={DEMO_TODAY} page="/">
        <nav aria-label="sidebar">
          <BisqueNav slot="nav.primary" current={page} onSelect={setPage} />
        </nav>
        {page && <BisquePage slot="nav.primary" id={page} />}
      </BisqueProvider>
    );
  }
  const view = render(<Shell />);
  return { host, store, outbound, view };
}

async function ask(prompt: string) {
  const box = await screen.findByLabelText("Describe a view or a tool…");
  fireEvent.change(box, { target: { value: prompt } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
}

const metric = (root: HTMLElement, id: string) => root.querySelector(`[data-metric="${id}"]`) as HTMLElement;
/** Waits until `selector` matches inside `root`. */
const found = (root: ParentNode, selector: string) =>
  waitFor(() => {
    const el = root.querySelector(selector);
    if (!el) throw new Error(`no ${selector} yet`);
    return el as HTMLElement;
  });

describe("a calculator board", () => {
  it("is proposed, previewed and applied; inputs recompute in place and nothing leaves the page", async () => {
    const { store, outbound, view } = await authoring();
    fireEvent.click(await screen.findByRole("button", { name: /Add a page/ }));
    await ask("Create an interactive break-even calculator with KPI cards and a revenue-versus-cost chart");
    const card = (await screen.findByText("Break-even calculator")).closest(".bq-proposal") as HTMLElement;
    expect(card.textContent).toContain("Break-even units = fixed costs (RON) ÷ contribution margin / unit (only when above zero), rounded up.");
    await waitFor(() => expect(metric(card, "be_units").textContent).toContain("1,000"));
    expect(metric(card, "profit").dataset.tone).toBe("good");
    expect(card.querySelector("[data-mark]")).toBeTruthy();
    // Boards take no diagnostics round.
    expect(outbound.some((o) => o.url.includes("/diagnostics"))).toBe(false);

    fireEvent.click(within(card).getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Break-even" })).toBeTruthy());
    expect((await store.list({ tenant: "stv-foods", user: "ana" }))[0].draft).toMatchObject({ manifest: { reads: [], acts: [] } });
    fireEvent.click(screen.getByRole("button", { name: "Break-even" }));
    const page = await found(view.container, "[data-bisque-page]");
    await waitFor(() => expect(metric(page, "margin").textContent).toContain("20"));

    // A price below the variable cost: no break-even point, a loss, both marked.
    const sent = outbound.length;
    fireEvent.change(within(page).getByLabelText("Selling price per unit"), { target: { value: "25" } });
    await waitFor(() => expect(metric(page, "margin").dataset.tone).toBe("bad"));
    expect(metric(page, "be_units").textContent).toContain("—");
    expect(metric(page, "profit").dataset.tone).toBe("bad");
    expect(page.querySelector("[data-mark]")).toBeNull();
    // Typing is not saved and not sent anywhere.
    fireEvent.change(within(page).getByLabelText("Fixed costs (RON)"), { target: { value: "not a number" } });
    expect(outbound.length).toBe(sent);
    expect((await store.list({ tenant: "stv-foods", user: "ana" }))[0].rev).toBe(1);
  });

  it("shows what the app cannot provide instead of leaving it out", async () => {
    await authoring();
    fireEvent.click(await screen.findByRole("button", { name: /Add a page/ }));
    await ask("Create a CFO early warning system with overdue invoices, supplier payments, net income, cash balances and receivables");
    const card = (await screen.findByText("CFO early warning")).closest(".bq-proposal") as HTMLElement;
    const gaps = await found(card, "[data-bisque-gaps]");
    expect(gaps.textContent).toContain("Overdue customer invoices: the app does not share this data with Bisque.");
    expect(gaps.querySelectorAll("li")).toHaveLength(5);
    await waitFor(() => expect(card.querySelectorAll("[data-bisque-block] svg, [data-bisque-block] table").length).toBe(3));
  });
});

describe("a finance board", () => {
  it("renders KPI cards, tables and charts with overdue and negative results marked", async () => {
    const store = seedFinance();
    const view = render(
      <BisqueProvider
        config={financeContract}
        executor={memoryExecutor(() => store)}
        store={memoryArtifactStore()}
        identity={{ tenant: "t", user: "u", role: "member", locale: "en" }}
        today={FINANCE_TODAY}
      >
        <ArtifactBody draft={cfoDraft as unknown as Draft} artifactId="a1" context={{}} />
      </BisqueProvider>,
    );
    const block = (i: number) => view.container.querySelector(`[data-bisque-block="${i}"]`) as HTMLElement;
    await waitFor(() => expect(block(0).querySelector(".bq-kpi")?.textContent).toBe("43,451"));
    await waitFor(() => expect(block(2).querySelector(".bq-kpi")?.getAttribute("data-tone")).toBe("bad"));
    // Overdue invoices: every row is marked, the oldest as a problem.
    await waitFor(() => expect(block(3).querySelectorAll("tbody tr").length).toBeGreaterThan(0));
    const tones = [...block(3).querySelectorAll("tbody tr")].map((r) => r.getAttribute("data-tone"));
    expect(tones.every((x) => x === "bad" || x === "warn")).toBe(true);
    expect(tones).toContain("bad");
    // Monthly comparison: the loss-making month is the one row marked, its month formatted.
    await waitFor(() => expect(block(7).querySelectorAll("tbody tr")).toHaveLength(6));
    const marked = [...block(7).querySelectorAll("tbody tr")].filter((r) => r.getAttribute("data-tone") === "bad");
    expect(marked).toHaveLength(1);
    expect(marked[0].textContent).toContain(new Date(`${LOSS_MONTH}T00:00:00Z`).toLocaleDateString("en", { month: "short", year: "numeric", timeZone: "UTC" }));
    // Net margin chart: the negative bar is drawn below zero in the problem tone.
    await waitFor(() => expect(block(6).querySelectorAll("rect")).toHaveLength(6));
    expect([...block(6).querySelectorAll("rect")].filter((r) => r.getAttribute("fill")?.includes("--bq-bad"))).toHaveLength(1);
    expect(view.container.querySelector("[data-bisque-gaps]")?.textContent).toContain("it needs data from outside the app");
  });
});
