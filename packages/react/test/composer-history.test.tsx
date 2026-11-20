import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { signToken } from "@bisque/core";
import { defineBisque, toManifest, z } from "@bisque/contract";
import { memoryExecutor } from "@bisque/ir";
import { createConductorApp, memoryUsage, ScriptedProvider, staticRegistry } from "@bisque/conductor";
import { BisqueProvider, BisqueSlot, httpConductorClient, memoryArtifactStore } from "../src";

const SECRET = "sk_test";
const contract = defineBisque({ app: "tracker", resources: { cards: { fields: { id: z.string(), title: z.string() } } }, slots: { home: { accepts: ["spec"] } } });
const manifest = toManifest(contract);
afterEach(cleanup);

describe("composer history", () => {
  it("keeps working after a model answer longer than the protocol allows a turn", async () => {
    const long = "word ".repeat(1200);
    const model = new ScriptedProvider((_req, call) => [{ type: "text", text: call === 0 ? long : "short answer" }]);
    const app = createConductorApp({
      registry: staticRegistry([{ app: "tracker", secretKey: SECRET, allowedOrigins: [] }], [{ manifest, review: null }], { requireSignature: false }),
      model,
      usage: memoryUsage(),
    });
    const statuses: number[] = [];
    const conductor = httpConductorClient({
      url: "http://c.test",
      tokenUrl: "/token",
      fetch: async (url, init) => {
        if (url === "/token")
          return new Response(JSON.stringify({ token: await signToken({ app: "tracker", tenant: "t", sub: "u", role: "member" }, SECRET), expiresAt: Date.now() + 9e5 }));
        const res = await app.request(String(url), init);
        statuses.push(res.status);
        return res;
      },
    });
    render(
      <BisqueProvider
        config={contract}
        executor={memoryExecutor(() => ({ cards: [] }))}
        store={memoryArtifactStore()}
        conductor={conductor}
        identity={{ tenant: "t", user: "u", role: "member", locale: "en" }}
      >
        <BisqueSlot id="home" context={{}} />
      </BisqueProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: /Add a view/ }));
    const box = await screen.findByLabelText("Describe a view or a tool…");
    for (const prompt of ["explain this", "and again"]) {
      fireEvent.change(box, { target: { value: prompt } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(statuses.length).toBe(prompt === "explain this" ? 1 : 2));
    }
    expect(statuses).toEqual([200, 200]);
    expect(await screen.findByText("short answer")).toBeTruthy();
  });
});
