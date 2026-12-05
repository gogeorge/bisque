import { describe, expect, it } from "vitest";
import { signToken } from "@crasi/bisque-core";
import { contractHash, defineBisque, toManifest, z } from "@crasi/bisque-contract";
import { createConductorApp, memoryUsage, ScriptedProvider, staticRegistry, toolUse, type ModelBlock, type ModelRequest } from "../src";

const SECRET = "sk_test_tracker";
const contract = defineBisque({
  app: "tracker",
  resources: { cards: { fields: { id: z.string(), title: z.string(), priority: z.enum(["normal", "high"]), created_at: z.iso.datetime() } } },
  slots: { home: { accepts: ["spec"] } },
  automations: { cadence: "day", channels: { email: { label: "email" } } },
});
const manifest = toManifest(contract);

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

async function setup(respond: (req: ModelRequest, call: number) => ModelBlock[]) {
  const hash = await contractHash(manifest);
  const model = new ScriptedProvider(respond);
  const usage = memoryUsage();
  const registry = staticRegistry([{ app: "tracker", secretKey: SECRET, allowedOrigins: [] }], [{ manifest, review: { contractHash: hash, signer: "t", signedAt: "2026-11-09" } }]);
  const app = createConductorApp({ registry, model, usage });
  const token = await signToken({ app: "tracker", tenant: "t1", sub: "u1", role: "member" }, SECRET);
  const propose = (prompt: string, extra: Record<string, unknown> = {}) =>
    app.request("/v1/propose", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ prompt, context: { slot: "home", locale: "en", values: {} }, contract: { app: "tracker", version: manifest.version, hash }, ...extra }),
    });
  return { model, usage, propose };
}

describe("automation proposals in the conductor", () => {
  it("returns a validated automation and gives the model the automation format", async () => {
    const { propose, model, usage } = await setup(() => [toolUse("propose_automation", { automation: alert })]);
    const body = await (await propose("email me when a critical card is open for more than a week", { automations: true })).json();
    expect(body).toMatchObject({ type: "automation", automation: { then: { notify: "email" } }, repaired: false });
    const system = model.requests[0].system.map((b) => b.text).join("\n");
    expect(system).toContain("## Automation format");
    expect(system).toContain("channel email");
    expect(JSON.stringify(model.requests[0].messages)).toContain('\\"automations\\":\\"on\\"');
    expect(usage.events[0]).toMatchObject({ outcome: "automation" });
  });

  it("repairs an invalid automation once", async () => {
    const { propose, model } = await setup((_, call) =>
      call === 0
        ? [toolUse("propose_automation", { automation: { ...alert, then: { notify: "sms" }, manifest: { ...alert.manifest, channels: ["sms"] } } })]
        : [toolUse("propose_automation", { automation: alert })],
    );
    const body = await (await propose("text me", { automations: true })).json();
    expect(body).toMatchObject({ type: "automation", repaired: true });
    expect(JSON.stringify(model.requests[1].messages)).toContain('unknown channel \\"sms\\"');
  });

  it("answers with a limit when the host did not turn automations on for this request", async () => {
    const { propose, model, usage } = await setup(() => [toolUse("propose_automation", { automation: alert })]);
    const body = await (await propose("email me")).json();
    expect(body).toMatchObject({ type: "limit", capability: "automations" });
    expect(JSON.stringify(model.requests[0].messages)).toContain('\\"automations\\":\\"off\\"');
    expect(usage.events.some((e) => e.kind === "ceiling")).toBe(true);
  });

  it("sends the automation being revised", async () => {
    const { propose, model } = await setup(() => [toolUse("propose_automation", { automation: { ...alert, schedule: { every: "week", on: "mon" } } })]);
    const body = await (await propose("make it weekly", { automations: true, currentAutomation: alert })).json();
    expect(body).toMatchObject({ type: "automation", automation: { schedule: { every: "week", on: "mon" } } });
    expect(JSON.stringify(model.requests[0].messages)).toContain("Current automation (revise this)");
    expect(model.requests[0].callType).toBe("refine");
  });
});
