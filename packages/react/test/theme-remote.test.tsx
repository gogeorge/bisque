import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { signToken, type Identity } from "@crasi/bisque-core";
import { toManifest } from "@crasi/bisque-contract";
import { memoryExecutor, runIR, type IR } from "@crasi/bisque-ir";
import { createConductorApp, memoryUsage, ScriptedProvider, staticRegistry, toolUse } from "@crasi/bisque-conductor";
import { contract, derivedResources, seedStore, DEMO_TODAY } from "../../../examples/4caster-fixture/src";
import { BisqueProvider, BisqueSlot, httpConductorClient, memoryArtifactStore, remoteExecutor } from "../src";

const SECRET = "sk_test";
const manifest = toManifest(contract);
afterEach(cleanup);

type Apply = (tokens: Record<string, string>) => Promise<{ ok: true } | { ok: false; message: string }>;
function mount(identity: Identity, onThemeApply = vi.fn<Apply>(async () => ({ ok: true })), onThemePreview = vi.fn()) {
  const model = new ScriptedProvider(() => [toolUse("propose_theme", { tokens: { accent: "#0f5c8a", radius: "4px" } })]);
  const app = createConductorApp({
    registry: staticRegistry([{ app: "4caster", secretKey: SECRET, allowedOrigins: [] }], [{ manifest, review: null }], { requireSignature: false }),
    model,
    usage: memoryUsage(),
  });
  const conductor = httpConductorClient({
    url: "http://c.test",
    tokenUrl: "/token",
    fetch: async (url, init) => {
      if (url === "/token")
        return new Response(
          JSON.stringify({ token: await signToken({ app: "4caster", tenant: identity.tenant, sub: identity.user, role: identity.role }, SECRET), expiresAt: Date.now() + 9e5 }),
        );
      return app.request(String(url), init);
    },
  });
  const store = seedStore({ today: DEMO_TODAY });
  render(
    <BisqueProvider
      config={contract}
      executor={memoryExecutor(() => store, derivedResources)}
      store={memoryArtifactStore()}
      conductor={conductor}
      identity={identity}
      theme={{ accent: "#2f6fdb", radius: "8px" }}
      onThemeApply={onThemeApply}
      onThemePreview={onThemePreview}
    >
      <BisqueSlot id="month.below-table" context={{ month: "2026-10-01" }} />
    </BisqueProvider>,
  );
  return { model, onThemeApply, onThemePreview };
}

async function ask(prompt: string) {
  fireEvent.click(await screen.findByRole("button", { name: /Add a view/ }));
  fireEvent.change(await screen.findByLabelText("Describe a view or a tool…"), { target: { value: prompt } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
}

describe("theme proposals in the composer", () => {
  it("shows code-generated lines, previews, applies the merged token set, and undoes", async () => {
    const { onThemeApply, onThemePreview, model } = mount({ tenant: "t", user: "u", role: "admin", locale: "en" });
    await ask("use our company blue");
    const card = (await screen.findByText("New look")).closest(".bq-proposal") as HTMLElement;
    expect(card.textContent).toContain("Accent: #2f6fdb → #0f5c8a");
    expect(card.textContent).toContain("Radius: 8px → 4px");
    await waitFor(() => expect(onThemePreview).toHaveBeenCalledWith({ accent: "#0f5c8a", radius: "4px" }));
    // The current theme went to the conductor, so "a bit darker" has something to refine.
    expect(JSON.stringify(model.requests[0].messages)).toContain("#2f6fdb");
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(onThemeApply).toHaveBeenCalledWith({ accent: "#0f5c8a", radius: "4px" }));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(onThemeApply).toHaveBeenLastCalledWith({ accent: "#2f6fdb", radius: "8px" }));
  });

  it("does not send the theme or show a card for a member", async () => {
    const { onThemeApply, model } = mount({ tenant: "t", user: "u", role: "member", locale: "en" });
    await ask("use our company blue");
    expect(await screen.findByText("The proposal did not pass validation.")).toBeTruthy();
    expect(screen.queryByText("New look")).toBeNull();
    expect(JSON.stringify(model.requests[0].messages)).not.toContain("Current theme");
    expect(onThemeApply).not.toHaveBeenCalled();
  });

  it("shows the host's own refusal (e.g. contrast) instead of applying", async () => {
    mount(
      { tenant: "t", user: "u", role: "owner", locale: "en" },
      vi.fn<Apply>(async () => ({ ok: false, message: "Too little contrast." })),
    );
    await ask("make it pale yellow");
    fireEvent.click(await screen.findByRole("button", { name: "Apply" }));
    expect(await screen.findByText("Too little contrast.")).toBeTruthy();
  });
});

describe("remoteExecutor", () => {
  it("caches per query, shares in-flight requests, and re-runs after invalidate", async () => {
    const store = seedStore({ today: DEMO_TODAY });
    const query = vi.fn(async ({ ir, params }: { ir: IR; params?: Record<string, unknown> }) =>
      runIR(ir, (r) => (derivedResources as never as Record<string, (s: typeof store) => never[]>)[r]?.(store) ?? (store as never as Record<string, never[]>)[r], {
        manifest,
        params,
      }),
    );
    const ex = remoteExecutor({ query });
    const ir = { scan: "products", select: ["name"], limit: 5 } as IR;
    const [a, b] = await Promise.all([ex.run(ir, { manifest }), ex.run(ir, { manifest })]);
    expect(a).toBe(b);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).not.toHaveProperty("manifest");
    const heard = vi.fn();
    ex.subscribe!(heard);
    const v0 = ex.version();
    ex.invalidate();
    expect(heard).toHaveBeenCalled();
    expect(ex.version()).not.toBe(v0);
    await ex.run(ir, { manifest });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("does not cache a failed request", async () => {
    let fail = true;
    const ex = remoteExecutor({
      query: async () => {
        if (fail) throw new Error("offline");
        return { rows: [], total: 0, truncated: false, resolution: [] };
      },
    });
    const ir = { scan: "products", select: ["name"], limit: 5 } as IR;
    await expect(ex.run(ir, { manifest })).rejects.toThrow("offline");
    fail = false;
    await new Promise((r) => setTimeout(r, 0));
    await expect(ex.run(ir, { manifest })).resolves.toMatchObject({ total: 0 });
  });
});

describe("chrome vs theme tokens", () => {
  it("keeps the host's theme tokens out of the chrome's CSS when chrome is given", async () => {
    const { chromeVars, themeVars } = await import("../src");
    expect(themeVars(manifest, { ink: "#112233" })).toEqual({ "--bq-ink": "#112233" });
    expect(chromeVars({ ink: "#112233", radius: "url(x)", font: "mono" })).toEqual({ "--bq-ink": "#112233", "--bq-font": expect.stringContaining("monospace") });
    const store = seedStore({ today: DEMO_TODAY });
    const { container } = render(
      <BisqueProvider
        config={contract}
        executor={memoryExecutor(() => store, derivedResources)}
        store={memoryArtifactStore()}
        identity={{ tenant: "t", user: "u", role: "admin", locale: "en" }}
        theme={{ ink: "#112233" }}
        chrome={{}}
      >
        <span />
      </BisqueProvider>,
    );
    expect((container.querySelector(".bq-root") as HTMLElement).getAttribute("style") ?? "").not.toContain("--bq-ink");
  });
});

describe("proposal card layout and dates", () => {
  it("formats ISO date-times as dates, with the year only when it is not this year", async () => {
    const { formatCell } = await import("../src");
    const year = new Date().getUTCFullYear();
    expect(formatCell(`${year}-06-10T09:00:00.000Z`, "date", "en")).toBe("Jun 10");
    expect(formatCell("2019-06-10T09:00:00Z", "date", "en")).toBe("Jun 10, 2019");
    expect(formatCell("not a date", "date", "en")).toBe("not a date");
  });

  it("puts Apply above the live preview, so a long table cannot hide it", async () => {
    const draft = { ...(await import("../../../examples/4caster-fixture/src")).sankeyDraft };
    const model = new ScriptedProvider(() => [toolUse("propose_spec", { draft })]);
    const app = createConductorApp({
      registry: staticRegistry([{ app: "4caster", secretKey: SECRET, allowedOrigins: [] }], [{ manifest, review: null }], { requireSignature: false }),
      model,
      usage: memoryUsage(),
    });
    const identity: Identity = { tenant: "t", user: "u", role: "member", locale: "en" };
    const conductor = httpConductorClient({
      url: "http://c.test",
      tokenUrl: "/token",
      fetch: async (url, init) =>
        url === "/token"
          ? new Response(JSON.stringify({ token: await signToken({ app: "4caster", tenant: "t", sub: "u", role: "member" }, SECRET), expiresAt: Date.now() + 9e5 }))
          : app.request(String(url), init),
    });
    const store = seedStore({ today: DEMO_TODAY });
    render(
      <BisqueProvider config={contract} executor={memoryExecutor(() => store, derivedResources)} store={memoryArtifactStore()} conductor={conductor} identity={identity}>
        <BisqueSlot id="month.below-table" context={{ month: "2026-10-01" }} />
      </BisqueProvider>,
    );
    await ask("sankey");
    const apply = await screen.findByRole("button", { name: "Apply" });
    const preview = document.querySelector(".bq-preview")!;
    expect(apply.compareDocumentPosition(preview) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
