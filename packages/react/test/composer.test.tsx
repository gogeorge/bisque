import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { defineBisque, z } from "@bisque/contract";
import { memoryExecutor } from "@bisque/ir";
import type { ProposeRequest, ProposeResponse } from "@bisque/spec";
import { BisqueProvider, BisqueSlot, memoryArtifactStore, memoryPreferenceStore, type ComposerFeedback, type ConductorClient } from "../src";

const contract = defineBisque({
  app: "tracker",
  resources: { cards: { fields: { id: z.string(), title: z.string() }, values: { title: "share" } } },
  context: { month: { type: z.string(), pages: ["/"] } },
  slots: { home: { accepts: ["spec"], context: ["month"], starters: ["Open cards by week"] } },
});

type Reply = ProposeResponse | ((req: ProposeRequest, signal?: AbortSignal) => Promise<ProposeResponse>);

/** A conductor whose replies the test queues, and which records every request. */
function fakeConductor(replies: Reply[]) {
  const requests: ProposeRequest[] = [];
  const client: ConductorClient = {
    async propose(req, o) {
      requests.push(structuredClone(req));
      const r = replies.shift() ?? { type: "answer", text: "ok" };
      return typeof r === "function" ? r(req, o?.signal) : r;
    },
    async diagnostics() {
      return { type: "ok" };
    },
  };
  return { client, requests };
}

function mount(
  conductor: ConductorClient,
  extra: { onFeedback?: (f: ComposerFeedback) => void; glossary?: Record<string, string>; onGlossaryChange?: (g: Record<string, string>) => void; role?: string } = {},
) {
  const { role = "member", ...props } = extra;
  return render(
    <BisqueProvider
      config={contract}
      executor={memoryExecutor(() => ({ cards: [{ id: "c1", title: "Fix login" }] }))}
      store={memoryArtifactStore()}
      conductor={conductor}
      identity={{ tenant: "t", user: "u", role, locale: "en" }}
      page="/"
      preferences={prefs}
      {...props}
    >
      <BisqueSlot id="home" context={{ month: "2026-11-01" }} />
    </BisqueProvider>,
  );
}

const open = async () => {
  fireEvent.click(await screen.findByRole("button", { name: /Add a view/ }));
  return (await screen.findByLabelText("Describe a view or a tool…")) as HTMLTextAreaElement;
};
const say = async (box: HTMLTextAreaElement, text: string) => {
  fireEvent.change(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: "Enter" });
};

let prefs = memoryPreferenceStore();
beforeEach(() => {
  sessionStorage.clear();
  prefs = memoryPreferenceStore();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("composer", () => {
  it("welcomes with what it can do and the slot's starters", async () => {
    const { client, requests } = fakeConductor([]);
    mount(client);
    await open();
    expect(screen.getByText(/Describe what you want to see or do/)).toBeTruthy();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Open cards by week" }));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0].prompt).toBe("Open cards by week");
  });

  it("formats answers as text, never as HTML or links", async () => {
    const { client } = fakeConductor([{ type: "answer", text: "Here is **why**:\n- one `code`\n- two <img src=x onerror=alert(1)> https://evil.example" }]);
    mount(client);
    await say(await open(), "why?");
    const strong = await screen.findByText("why");
    expect(strong.tagName).toBe("STRONG");
    const log = screen.getByRole("log");
    expect(log.querySelectorAll("li")).toHaveLength(2);
    expect(log.querySelector("code")?.textContent).toBe("code");
    expect(log.querySelector("img, a")).toBeNull();
    expect(log.textContent).toContain("<img src=x onerror=alert(1)> https://evil.example");
  });

  it("stops a request: the prompt returns to the box and the late answer is dropped", async () => {
    let release!: (r: ProposeResponse) => void;
    let aborted = false;
    const { client } = fakeConductor([
      (_req, signal) =>
        new Promise((resolve) => {
          release = resolve;
          signal?.addEventListener("abort", () => (aborted = true));
        }),
    ]);
    mount(client);
    const box = await open();
    await say(box, "slow question");
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    expect(aborted).toBe(true);
    expect(box.value).toBe("slow question");
    expect(screen.getByText("Stopped")).toBeTruthy();
    await act(async () => release({ type: "answer", text: "too late" }));
    expect(screen.queryByText("too late")).toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
  });

  it("offers Try again after a failure, without the failed prompt in the next request's history", async () => {
    const { client, requests } = fakeConductor([
      { type: "error", message: "The assistant is unavailable right now." },
      { type: "answer", text: "back" },
    ]);
    mount(client);
    await say(await open(), "first try");
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("back")).toBeTruthy();
    expect(requests.map((r) => r.prompt)).toEqual(["first try", "first try"]);
    expect(requests[1].history).toEqual([]);
  });

  it("waits out a rate limit before sending again", async () => {
    const { client, requests } = fakeConductor([{ type: "error", message: "Too many requests.", retryAfterSeconds: 2 }]);
    mount(client);
    const box = await open();
    await say(box, "hello");
    const retry = await screen.findByRole("button", { name: /Try again in \ds/ });
    expect((retry as HTMLButtonElement).disabled).toBe(true);
    await say(box, "again");
    expect(requests).toHaveLength(1);
    await waitFor(() => expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy(), { timeout: 3500 });
  });

  it("edits the last prompt: it and its reply leave the conversation", async () => {
    const { client, requests } = fakeConductor([
      { type: "answer", text: "first answer" },
      { type: "answer", text: "second answer" },
    ]);
    mount(client);
    const box = await open();
    await say(box, "a typo");
    await screen.findByText("first answer");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(box.value).toBe("a typo");
    expect(screen.queryByText("first answer")).toBeNull();
    await say(box, "no typo");
    await screen.findByText("second answer");
    expect(requests[1].history).toEqual([]);
  });

  it("recalls earlier prompts with the arrow keys", async () => {
    const { client } = fakeConductor([]);
    mount(client);
    const box = await open();
    await say(box, "one");
    await screen.findAllByText("ok");
    await say(box, "two");
    await waitFor(() => expect(screen.getAllByText("ok")).toHaveLength(2));
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(box.value).toBe("two");
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(box.value).toBe("one");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(box.value).toBe("two");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(box.value).toBe("");
  });

  it("keeps an unsent draft when the sheet closes and reopens", async () => {
    const { client } = fakeConductor([]);
    mount(client);
    fireEvent.change(await open(), { target: { value: "half a thought" } });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(((await open()) as HTMLTextAreaElement).value).toBe("half a thought");
  });

  it("copies an answer", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { client } = fakeConductor([{ type: "answer", text: "copy me" }]);
    mount(client);
    await say(await open(), "q");
    await screen.findByText("copy me");
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("copy me"));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
  });

  it("hands ratings to the host, once per reply, with the prompt that produced it", async () => {
    const got: ComposerFeedback[] = [];
    const { client } = fakeConductor([{ type: "answer", text: "an answer" }]);
    mount(client, { onFeedback: (f) => got.push(f) });
    await say(await open(), "rate this");
    await screen.findByText("an answer");
    fireEvent.click(screen.getByRole("button", { name: "Bad reply" }));
    fireEvent.click(screen.getByRole("button", { name: "Good reply" }));
    expect(got).toEqual([{ rating: "down", kind: "answer", prompt: "rate this", slot: "home" }]);
    expect(screen.getByText("Thanks for the feedback")).toBeTruthy();
  });

  it("shows no rating buttons when the host takes no feedback", async () => {
    const { client } = fakeConductor([{ type: "answer", text: "an answer" }]);
    mount(client);
    await say(await open(), "q");
    await screen.findByText("an answer");
    expect(screen.queryByRole("button", { name: "Good reply" })).toBeNull();
  });

  it("lists what the last request carried, from the request itself", async () => {
    const { client, requests } = fakeConductor([]);
    mount(client);
    await say(await open(), "cards by owner");
    await waitFor(() => expect(requests).toHaveLength(1));
    const panel = screen.getByText("What was sent to the assistant").closest("details")!;
    const text = within(panel).getByRole("list").textContent ?? "";
    expect(text).toContain("Your message (14 characters)");
    expect(text).toContain("Page context: month = 2026-11-01");
    expect(text).toContain("cards.title (1)");
    expect(text).toContain("None of your records");
    expect(requests[0].sharedValues).toEqual({ "cards.title": ["Fix login"] });
  });

  it("starts a new conversation that the model sees as new", async () => {
    const { client, requests } = fakeConductor([]);
    mount(client);
    const box = await open();
    await say(box, "first");
    await screen.findByText("ok");
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(screen.queryByText("first")).toBeNull();
    await say(box, "fresh");
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1].history).toEqual([]);
  });

  it("sends the user's standing instructions and lists them as sent", async () => {
    const { client, requests } = fakeConductor([]);
    mount(client);
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Assistant settings" }));
    fireEvent.change(screen.getByRole("textbox", { name: /Your instructions for the assistant/ }), { target: { value: "Use pieces, not RON." } });
    fireEvent.click(within(screen.getByRole("region", { name: "Assistant settings" })).getByRole("button", { name: "Save" }));
    await screen.findByText("Saved.");
    await say(screen.getByLabelText("Describe a view or a tool…") as HTMLTextAreaElement, "sales by account");
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0].instructions).toBe("Use pieces, not RON.");
    expect(screen.getByText("What was sent to the assistant").closest("details")!.textContent).toContain("Your standing instructions (20 characters)");
  });

  it("saves a prompt and offers it the next time", async () => {
    const { client, requests } = fakeConductor([]);
    mount(client);
    const box = await open();
    await say(box, "open cards by week");
    fireEvent.click(await screen.findByRole("button", { name: "☆ Save prompt" }));
    await screen.findByRole("button", { name: "★ Saved" });
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    fireEvent.click(await screen.findByRole("button", { name: "★ open cards by week" }));
    await waitFor(() => expect(requests.map((r) => r.prompt)).toEqual(["open cards by week", "open cards by week"]));
  });

  it("lets workspace admins edit the glossary, which travels with prompts; members cannot", async () => {
    const saved: Record<string, string>[] = [];
    const { client, requests } = fakeConductor([]);
    mount(client, { role: "admin", glossary: { "big accounts": "Alder and Brightway" }, onGlossaryChange: (g) => void saved.push(g) });
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Assistant settings" }));
    const panel = screen.getByRole("region", { name: "Assistant settings" });
    fireEvent.click(within(panel).getByRole("button", { name: "+ Add a term" }));
    const terms = within(panel).getAllByRole("textbox", { name: "Term" });
    fireEvent.change(terms[1], { target: { value: "  slow movers " } });
    fireEvent.change(within(panel).getAllByRole("textbox", { name: "Meaning" })[1], { target: { value: "products with under 10 pieces a month" } });
    fireEvent.click(within(panel).getAllByRole("button", { name: "Save" })[1]);
    await waitFor(() => expect(saved).toEqual([{ "big accounts": "Alder and Brightway", "slow movers": "products with under 10 pieces a month" }]));
    await say(screen.getByLabelText("Describe a view or a tool…") as HTMLTextAreaElement, "x");
    await waitFor(() => expect(requests[0].glossary).toEqual({ "big accounts": "Alder and Brightway" }));
    cleanup();
    mount(fakeConductor([]).client, { glossary: {}, onGlossaryChange: () => {} });
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Assistant settings" }));
    expect(within(screen.getByRole("region", { name: "Assistant settings" })).queryByText("Workspace terms")).toBeNull();
  });
});
