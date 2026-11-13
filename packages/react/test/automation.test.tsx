import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { signToken, type Identity } from "@bisque/core";
import { defineBisque, toManifest, z } from "@bisque/contract";
import { memoryExecutor } from "@bisque/ir";
import { createConductorApp, memoryUsage, ScriptedProvider, staticRegistry, toolUse } from "@bisque/conductor";
import type { Automation } from "@bisque/spec";
import { BisqueProvider, BisqueSlot, httpConductorClient, memoryArtifactStore } from "../src";

const SECRET = "sk_test";
const contract = defineBisque({
  app: "tracker",
  resources: { cards: { fields: { id: z.string(), title: z.string().meta({ label: "card" }), priority: z.enum(["normal", "high"]), created_at: z.iso.datetime() } } },
  slots: { home: { accepts: ["spec"] } },
  automations: { cadence: "day", channels: { email: { label: "email" } } },
});
const manifest = toManifest(contract);
const rows = [
  { id: "c1", title: "Old and critical", priority: "high", created_at: "2026-10-01T08:00:00Z" },
  { id: "c2", title: "Fresh", priority: "high", created_at: "2026-11-08T08:00:00Z" },
];
const alert = {
  kind: "automation",
  title: { en: "Critical cards open over a week" },
  schedule: { every: "day" },
  data: {
    scan: "cards",
    where: [
      ["priority", "=", "high"],
      ["created_at", "<", { today: -7 }],
    ],
    select: ["id", "title"],
    limit: 100,
  },
  when: "rows",
  repeat: "new",
  key: "id",
  columns: [{ field: "title" }],
  then: { notify: "email" },
  manifest: { reads: ["cards"], acts: [], channels: ["email"] },
};
const store = { cards: rows };
afterEach(cleanup);

type Apply = (a: Automation, o: { replaces?: string }) => Promise<{ ok: true } | { ok: false; message: string }>;
function mount(identity: Identity, onAutomationApply?: Apply, data: Record<string, unknown[]> = store) {
  const model = new ScriptedProvider(() => [toolUse("propose_automation", { automation: alert })]);
  const app = createConductorApp({
    registry: staticRegistry([{ app: "tracker", secretKey: SECRET, allowedOrigins: [] }], [{ manifest, review: null }], { requireSignature: false }),
    model,
    usage: memoryUsage(),
  });
  const conductor = httpConductorClient({
    url: "http://c.test",
    tokenUrl: "/token",
    fetch: async (url, init) => {
      if (url === "/token")
        return new Response(
          JSON.stringify({ token: await signToken({ app: "tracker", tenant: identity.tenant, sub: identity.user, role: identity.role }, SECRET), expiresAt: Date.now() + 9e5 }),
        );
      return app.request(String(url), init);
    },
  });
  render(
    <BisqueProvider
      config={contract}
      executor={memoryExecutor(() => data as typeof store)}
      store={memoryArtifactStore()}
      conductor={conductor}
      identity={identity}
      today="2026-11-09"
      onAutomationApply={onAutomationApply}
    >
      <BisqueSlot id="home" context={{}} />
    </BisqueProvider>,
  );
  return { model };
}

async function ask(prompt: string) {
  fireEvent.click(await screen.findByRole("button", { name: /Add a view/ }));
  fireEvent.change(await screen.findByLabelText("Describe a view or a tool…"), { target: { value: prompt } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
}

describe("automation proposals in the composer", () => {
  it("shows code-written card text and today's matches, and hands the automation to the host on Apply", async () => {
    const onAutomationApply = vi.fn<Apply>(async () => ({ ok: true }));
    const { model } = mount({ tenant: "t", user: "u", role: "member", locale: "en" }, onAutomationApply);
    await ask("email me when a critical card is open for more than a week");
    const card = (await screen.findByText("Critical cards open over a week")).closest(".bq-proposal") as HTMLElement;
    expect(card.textContent).toContain("Every morning, checks:");
    expect(card.textContent).toContain("sends them to you by email");
    await waitFor(() => expect(card.textContent).toContain("Matches today: 1"));
    expect(card.textContent).toContain("Old and critical");
    expect(card.textContent).not.toContain("Fresh");
    expect(JSON.stringify(model.requests[0].messages)).toContain('\\"automations\\":\\"on\\"');
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(onAutomationApply).toHaveBeenCalledWith(alert, { replaces: undefined }));
  });

  it("tells the model automations are off when the host takes none", async () => {
    const { model } = mount({ tenant: "t", user: "u", role: "member", locale: "en" });
    await ask("email me");
    expect(await screen.findByText(/Not available here/)).toBeTruthy();
    expect(JSON.stringify(model.requests[0].messages)).toContain('\\"automations\\":\\"off\\"');
  });

  it("keeps the card open and shows the host's reason when the host refuses to save", async () => {
    const onAutomationApply = vi.fn<Apply>(async () => ({ ok: false, message: "You already have 20 automations." }));
    mount({ tenant: "t", user: "u", role: "member", locale: "en" }, onAutomationApply);
    await ask("email me when a critical card is open for more than a week");
    await screen.findByText("Critical cards open over a week");
    fireEvent.click(await screen.findByRole("button", { name: "Apply" }));
    expect(await screen.findByText("You already have 20 automations.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Apply" })).toBeTruthy();
    expect(screen.queryByText(/Automation saved/)).toBeNull();
  });

  it("says when nothing matches today, so the first run would be quiet", async () => {
    mount({ tenant: "t", user: "u", role: "member", locale: "en" }, async () => ({ ok: true }), { cards: [rows[1]] });
    await ask("email me when a critical card is open for more than a week");
    expect(await screen.findByText(/Nothing matches today/)).toBeTruthy();
  });

  it("removes Apply once the proposal is discarded", async () => {
    const onAutomationApply = vi.fn<Apply>(async () => ({ ok: true }));
    mount({ tenant: "t", user: "u", role: "member", locale: "en" }, onAutomationApply);
    await ask("email me when a critical card is open for more than a week");
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Apply" })).toBeNull());
    expect(onAutomationApply).not.toHaveBeenCalled();
  });
});
