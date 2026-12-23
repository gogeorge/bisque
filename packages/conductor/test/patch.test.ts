import { describe, expect, it } from "vitest";
import { signToken } from "@bisquejs/core";
import { contractHash, defineBisque, toManifest, type ContractInput } from "@bisquejs/contract";
import { financeContract } from "../../../examples/finance-fixture/src";
import { createConductorApp, memoryRegistry, memoryUsage, ScriptedProvider, toolUse, type ModelBlock } from "../src";

const SECRET = "sk_test_ledgerly";
const plain = financeContract as unknown as ContractInput;
const withMenu = defineBisque({ ...plain, surfaces: { "nav.main": { items: { home: { label: "Home", required: true }, history: { label: "History" } } } } });

async function setup(contract: ReturnType<typeof defineBisque>, respond: (call: number) => ModelBlock[]) {
  const model = new ScriptedProvider((_, call) => respond(call));
  const usage = memoryUsage();
  const app = createConductorApp({ registry: memoryRegistry([{ app: "ledgerly", secretKey: SECRET, allowedOrigins: ["*"] }]), model, usage });
  const manifest = toManifest(contract);
  const hash = await contractHash(manifest);
  await app.request("/v1/apps/ledgerly/contracts", {
    method: "POST",
    headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" },
    body: JSON.stringify({ manifest, review: { contractHash: hash, signer: "dev", signedAt: "2026-12-01" } }),
  });
  const token = await signToken({ app: "ledgerly", tenant: "t", sub: "u", role: "member" }, SECRET);
  const propose = async (extra: Record<string, unknown> = {}, slot = "nav.main") => {
    const r = await app.request("/v1/propose", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ prompt: "hide history", context: { slot, locale: "en", values: {} }, contract: { app: "ledgerly", version: "1.0.0", hash }, ...extra }),
    });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  return { model, usage, propose };
}

const patch = (hide: string[]) => ({ kind: "patch", title: { en: "Shorter menu" }, change: { hide }, placement: { slot: "nav.main" } });

describe("patches in the conductor", () => {
  it("proposes a patch, repairing one the host would refuse", async () => {
    const { propose, model, usage } = await setup(withMenu, (call) => [toolUse("propose_patch", { draft: patch(call === 0 ? ["home"] : ["history"]) })]);
    const r = await propose();
    expect(r.body).toMatchObject({ type: "patch", repaired: true, draft: { change: { hide: ["history"] } } });
    expect(JSON.stringify(model.requests[1].messages.at(-1))).toContain("always shown");
    expect(usage.events.map((e) => (e as { outcome?: string }).outcome)).toEqual(["invalid", "patch"]);
  });

  it("revises the current patch", async () => {
    const { propose, model } = await setup(withMenu, () => [toolUse("propose_patch", { draft: patch(["history"]) })]);
    expect((await propose({ current: patch(["history"]) })).body.type).toBe("patch");
    expect(JSON.stringify(model.requests[0].messages)).toContain("Current patch (revise this");
  });

  it("offers the tool and its guide only to contracts that have something to change", async () => {
    const ask = () => [toolUse("ask", { question: "?", options: ["a", "b"] })];
    const on = await setup(withMenu, ask);
    await on.propose();
    expect(on.model.requests[0].tools.map((t) => t.name)).toContain("propose_patch");
    expect(on.model.requests[0].system[0].text).toContain("## Patch format");
    const off = await setup(financeContract, ask);
    await off.propose({}, "nav.primary");
    expect(off.model.requests[0].tools.map((t) => t.name)).not.toContain("propose_patch");
    expect(off.model.requests[0].system[0].text).not.toContain("propose_patch");
    // A surface this contract does not have is refused before any model call.
    expect((await off.propose()).status).toBe(400);
  });
});
