import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { signToken, type Identity } from "@crasi/bisque-core";
import { defineBisque, toManifest, z } from "@crasi/bisque-contract";
import { memoryExecutor } from "@crasi/bisque-ir";
import { createConductorApp, memoryUsage, ScriptedProvider, staticRegistry, toolUse } from "@crasi/bisque-conductor";
import type { Automation } from "@crasi/bisque-spec";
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
function mount(identity: Identity, onAutomationApply?: Apply) {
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
      executor={memoryExecutor(() => store)}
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
});
