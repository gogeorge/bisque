import { describe, expect, it } from "vitest";
import type { ProposeRequest } from "@bisque/spec";
import { httpConductorClient } from "../src";

const req = { prompt: "x" } as unknown as ProposeRequest;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** A fake host and conductor. `answer` decides each conductor response from the bearer token. */
function setup(answer: (token: string) => Response) {
  const minted: string[] = [];
  const seen: string[] = [];
  const client = httpConductorClient({
    url: "http://conductor.test/",
    tokenUrl: "/token",
    fetch: (async (url: string, init: RequestInit) => {
      if (url === "/token") {
        // Yield first, so calls made together are in flight together.
        await Promise.resolve();
        const token = `t${minted.length + 1}`;
        minted.push(token);
        return json({ token, expiresAt: Date.now() + 900_000 });
      }
      const token = String((init.headers as Record<string, string>).authorization).replace("Bearer ", "");
      seen.push(token);
      return answer(token);
    }) as typeof fetch,
  });
  return { client, minted, seen };
}

describe("httpConductorClient", () => {
  it("shares one token fetch between parallel calls, and reuses it afterwards", async () => {
    const { client, minted, seen } = setup(() => json({ type: "answer", text: "ok" }));
    await Promise.all([client.propose(req), client.propose(req), client.propose(req)]);
    await client.propose(req);
    expect(minted).toEqual(["t1"]);
    expect(seen).toEqual(["t1", "t1", "t1", "t1"]);
  });

  it("retries once with a fresh token when the conductor answers 401", async () => {
    const { client, minted, seen } = setup((t) => (t === "t1" ? json({ error: "session token expired" }, 401) : json({ type: "answer", text: "ok" })));
    expect(await client.propose(req)).toEqual({ type: "answer", text: "ok" });
    expect(minted).toEqual(["t1", "t2"]);
    expect(seen).toEqual(["t1", "t2"]);
  });

  it("stops after one retry and reports the conductor's message", async () => {
    const { client, seen } = setup(() => json({ error: "unknown app" }, 401));
    expect(await client.propose(req)).toMatchObject({ type: "error", message: "unknown app" });
    expect(seen).toHaveLength(2);
  });

  it("surfaces a refused request's message without retrying", async () => {
    const { client, seen } = setup(() => json({ error: "Too many requests. Try again in 9 seconds." }, 429));
    expect(await client.propose(req)).toMatchObject({ type: "error", message: "Too many requests. Try again in 9 seconds." });
    expect(seen).toHaveLength(1);
  });

  it("recovers after a failed token fetch", async () => {
    let fail = true;
    const client = httpConductorClient({
      url: "http://c.test",
      tokenUrl: "/token",
      fetch: (async (url: string) => {
        if (url !== "/token") return json({ type: "answer", text: "ok" });
        if (fail) return json({}, 500);
        return json({ token: "t", expiresAt: Date.now() + 900_000 });
      }) as typeof fetch,
    });
    await expect(client.propose(req)).rejects.toThrow(/token route returned 500/);
    fail = false;
    expect(await client.propose(req)).toMatchObject({ type: "answer" });
  });

  it("forgets its token, including one still on its way, when the user changes", async () => {
    const { client, minted, seen } = setup(() => json({ type: "answer", text: "ok" }));
    await client.propose(req);
    client.forget!();
    await client.propose(req);
    expect(seen).toEqual(["t1", "t2"]);
    // A token still being minted when forget() runs serves its own call only, and is not kept.
    client.forget!();
    const inFlight = client.propose(req);
    client.forget!();
    await inFlight;
    await client.propose(req);
    expect(minted).toEqual(["t1", "t2", "t3", "t4"]);
    expect(seen.slice(2)).toEqual(["t3", "t4"]);
  });
});
