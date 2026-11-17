import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Identity } from "@bisque/core";
import { memoryExecutor } from "@bisque/ir";
import { toManifest } from "@bisque/contract";
import type { Artifact, Draft, WorkspaceTemplate } from "@bisque/spec";
import { contract, DEMO_TODAY, derivedResources, seedStore } from "../../../examples/4caster-fixture/src";
import {
  BisqueProvider,
  BisqueSlot,
  BisqueTemplates,
  Kpi,
  memoryArtifactStore,
  memoryPreferenceStore,
  memoryTemplateStore,
  TemplateConflict,
  type ArtifactStore,
  type TemplateEvent,
  type TemplateStore,
} from "../src";

afterEach(cleanup);

const ana: Identity = { tenant: "stv-foods", user: "ana", role: "member", locale: "en", name: "Ana" };
const ion: Identity = { tenant: "stv-foods", user: "ion", role: "admin", locale: "en", name: "Ion" };
const mihai: Identity = { tenant: "stv-foods", user: "mihai", role: "member", locale: "en", name: "Mihai" };
const other: Identity = { tenant: "elsewhere", user: "zoe", role: "admin", locale: "en" };

const kpi = (title: string, extra: Record<string, unknown> = {}): Draft =>
  ({
    kind: "spec",
    body: {
      component: "kpi",
      title: { en: title },
      data: { scan: "sales", where: [["key_account_id", "!=", "Alder Foods"]], measures: [{ count: "*", as: "n" }], limit: 1 },
      encode: { value: "n", ...extra },
    },
    manifest: { reads: ["sales"], acts: [] },
    placement: { slot: "month.below-table" },
  }) as unknown as Draft;

async function seedView(store: ArtifactStore, title: string, owner = "ana"): Promise<Artifact> {
  return store.saveRevision(
    {
      id: `v_${title}`,
      rev: 0,
      tenant: "stv-foods",
      owner,
      visibility: "private",
      status: "live",
      draft: kpi(title),
      contractVersion: "1",
      format: 1,
      createdAt: "2026-11-01",
      updatedAt: "2026-11-01T10:00:00Z",
      updatedBy: owner,
    } as Artifact,
    null,
  );
}

function mount(who: Identity, stores: { artifacts: ArtifactStore; templates: TemplateStore }, opts: { gallery?: boolean; events?: TemplateEvent[] } = {}) {
  cleanup();
  return render(
    <BisqueProvider
      config={contract}
      executor={memoryExecutor(() => seedStore({ today: DEMO_TODAY }), derivedResources)}
      store={stores.artifacts}
      templates={stores.templates}
      onTemplateEvent={(e) => opts.events?.push(e)}
      identity={who}
      preferences={memoryPreferenceStore()}
      today={DEMO_TODAY}
    >
      <BisqueSlot id="month.below-table" context={{ month: "2026-10-01" }} />
      {opts.gallery && <BisqueTemplates context={{ month: "2026-10-01" }} />}
    </BisqueProvider>,
  );
}

const openMenu = async (title: string, item: string) => {
  const card = (await screen.findByRole("heading", { name: title })).closest("section")!;
  fireEvent.click(within(card).getByRole("button", { name: "Artifact menu" }));
  fireEvent.click(within(card).getByRole("menuitem", { name: item }));
  return card;
};

describe("workspace templates", () => {
  it("goes from a member's request, through an admin's approval, to anyone's copy", async () => {
    const stores = { artifacts: memoryArtifactStore(), templates: memoryTemplateStore() };
    const events: TemplateEvent[] = [];
    await seedView(stores.artifacts, "Lines outside Alder Foods");

    // Ana offers her view: she sees what it carries, and it waits for an admin.
    mount(ana, stores, { gallery: true, events });
    const card = await openMenu("Lines outside Alder Foods", "Publish as template…");
    const form = within(card).getByRole("form", { name: "Publish as template…" });
    expect(form.textContent).toContain("A workspace admin reviews it first");
    expect(form.textContent).toContain("“Alder Foods”");
    fireEvent.change(within(form).getByLabelText("What it is for (optional)"), { target: { value: "  Everything but Alder Foods,  this month " } });
    fireEvent.click(within(form).getByRole("button", { name: "Send for review" }));
    await screen.findByText(/Sent for review: Lines outside Alder Foods/);
    const [sent] = await stores.templates.list({ tenant: "stv-foods", user: "ana", reviewer: false });
    expect(sent).toMatchObject({
      status: "pending",
      submittedBy: "ana",
      note: "Everything but Alder Foods, this month",
      source: { artifact: "v_Lines outside Alder Foods", rev: 1 },
    });
    expect(sent.template).toMatchObject({ kind: "template", app: contract.app });
    expect(JSON.stringify(sent.template)).not.toMatch(/owner|history|"ana"/);
    expect(events.map((e) => e.kind)).toEqual(["submitted"]);
    const gallery = screen.getByRole("region", { name: "Templates" });
    expect(await within(gallery).findByRole("heading", { name: /Your requests/ })).toBeTruthy();
    expect(within(gallery).queryByRole("button", { name: "Approve" })).toBeNull();

    // Another member sees nothing yet: pending templates are for the author and the admins.
    mount(mihai, stores, { gallery: true });
    expect(await screen.findByText(/No templates yet/)).toBeTruthy();
    expect(screen.queryByText("Lines outside Alder Foods")).toBeNull();

    // Ion, an admin, previews it on his own data and approves.
    mount(ion, stores, { gallery: true, events });
    const queue = await screen.findByRole("heading", { name: /Waiting for review/ });
    const item = queue.nextElementSibling!.querySelector("li")! as HTMLElement;
    expect(item.textContent).toContain("by Ana");
    expect(item.textContent).toContain("“Alder Foods”");
    fireEvent.click(within(item).getByRole("button", { name: "Preview" }));
    await waitFor(() => expect(item.querySelector(".bq-kpi")).toBeTruthy());
    fireEvent.click(within(item).getByRole("button", { name: "Approve" }));
    await screen.findByText(/Approved: Lines outside Alder Foods/);
    expect((await stores.templates.get(sent.id))?.status).toBe("published");
    expect(events.map((e) => e.kind)).toEqual(["submitted", "published"]);

    // Mihai adds it from the slot's picker: a private view of his own, checked with his role.
    mount(mihai, stores);
    fireEvent.click(await screen.findByRole("button", { name: "From templates (1)" }));
    const picker = await screen.findByRole("region", { name: "Templates" });
    fireEvent.click(within(picker).getByRole("button", { name: "Add" }));
    await screen.findByText(/Added from templates: Lines outside Alder Foods/);
    const his = await stores.artifacts.list({ tenant: "stv-foods", user: "mihai" });
    expect(his).toHaveLength(1);
    expect(his[0]).toMatchObject({ owner: "mihai", visibility: "private", rev: 1 });
    expect(his[0].draft.body.title.en).toBe("Lines outside Alder Foods");
    expect(his[0].history).toBeUndefined();

    // Another workspace never sees it.
    expect(await stores.templates.list({ tenant: other.tenant, user: other.user, reviewer: true })).toEqual([]);
  });

  it("lets an admin decline with a reason the author reads", async () => {
    const stores = { artifacts: memoryArtifactStore(), templates: memoryTemplateStore() };
    await seedView(stores.artifacts, "Half done");
    mount(ana, stores);
    const card = await openMenu("Half done", "Publish as template…");
    fireEvent.click(within(card).getByRole("button", { name: "Send for review" }));
    await screen.findByText(/Sent for review/);

    mount(ion, stores, { gallery: true });
    const gallery = await screen.findByRole("region", { name: "Templates" });
    fireEvent.click(await within(gallery).findByRole("button", { name: "Reject" }));
    fireEvent.change(within(gallery).getByRole("textbox", { name: /Why/ }), { target: { value: "Name the accounts it leaves out" } });
    fireEvent.click(within(gallery).getByRole("button", { name: "Reject" }));
    await screen.findByText(/Not approved: Half done/);

    mount(ana, stores, { gallery: true });
    expect(await screen.findByText(/Not approved: Half done — Name the accounts it leaves out/)).toBeTruthy();
  });

  it("publishes an admin's own view at once, and a new version replaces the old one", async () => {
    const stores = { artifacts: memoryArtifactStore(), templates: memoryTemplateStore() };
    const view = await seedView(stores.artifacts, "Admin view", "ion");
    mount(ion, stores);
    let card = await openMenu("Admin view", "Publish as template…");
    expect(card.textContent).toContain("you publish it straight away");
    fireEvent.click(within(card).getByRole("button", { name: "Publish" }));
    await screen.findByText(/Published as a template: Admin view/);

    await stores.artifacts.saveRevision({ ...view, draft: kpi("Admin view v2") }, view.rev);
    mount(ion, stores);
    card = await openMenu("Admin view v2", "Publish as template…");
    expect(card.textContent).toContain("takes its place");
    fireEvent.click(within(card).getByRole("button", { name: "Publish" }));
    await screen.findByText(/Published as a template: Admin view v2/);
    const all = await stores.templates.list({ tenant: "stv-foods", user: "ion", reviewer: true });
    expect(all.map((x) => [x.template.draft.body.title.en, x.status])).toEqual([
      ["Admin view", "withdrawn"],
      ["Admin view v2", "published"],
    ]);
  });

  it("sending a view again replaces the request still waiting", async () => {
    const stores = { artifacts: memoryArtifactStore(), templates: memoryTemplateStore() };
    await seedView(stores.artifacts, "Twice");
    for (let i = 0; i < 2; i++) {
      mount(ana, stores);
      const card = await openMenu("Twice", "Publish as template…");
      if (i) expect(card.textContent).toContain("Already waiting for review");
      fireEvent.click(within(card).getByRole("button", { name: "Send for review" }));
      await screen.findByText(/Sent for review/);
    }
    const all = await stores.templates.list({ tenant: "stv-foods", user: "ana", reviewer: false });
    expect(all.map((x) => x.status)).toEqual(["withdrawn", "pending"]);
  });

  it("is not offered on someone else's view, and refuses notes with links", async () => {
    const stores = { artifacts: memoryArtifactStore(), templates: memoryTemplateStore() };
    const theirs = await seedView(stores.artifacts, "Theirs", "mihai");
    await stores.artifacts.saveRevision({ ...theirs, visibility: "workspace" }, theirs.rev);
    await seedView(stores.artifacts, "Mine");
    mount(ana, stores);
    const card = (await screen.findByRole("heading", { name: "Theirs" })).closest("section")!;
    fireEvent.click(within(card).getByRole("button", { name: "Artifact menu" }));
    expect(within(card).queryByRole("menuitem", { name: "Publish as template…" })).toBeNull();
    fireEvent.click(document.body);

    const mine = await openMenu("Mine", "Publish as template…");
    fireEvent.change(within(mine).getByLabelText("What it is for (optional)"), { target: { value: "see https://evil.example" } });
    fireEvent.click(within(mine).getByRole("button", { name: "Send for review" }));
    await screen.findByText(/Plain text only/);
    expect(await stores.templates.list({ tenant: "stv-foods", user: "ana", reviewer: false })).toEqual([]);
  });

  it("refuses review by a member, and a second decision on the same request", async () => {
    const templates = memoryTemplateStore();
    const entry: WorkspaceTemplate = {
      id: "t1",
      tenant: "stv-foods",
      template: { format: 1, kind: "template", app: contract.app, contractVersion: "1", draft: kpi("Queued") },
      status: "pending",
      submittedBy: "ana",
      submittedAt: "2026-11-02T09:00:00Z",
    };
    await templates.submit(entry);
    await templates.setStatus("t1", "pending", { status: "published", by: "ion", at: "2026-11-02T10:00:00Z" });
    await expect(templates.setStatus("t1", "pending", { status: "rejected", by: "eva", at: "2026-11-02T10:01:00Z" })).rejects.toBeInstanceOf(TemplateConflict);

    const stores = { artifacts: memoryArtifactStore(), templates };
    await templates.submit({ ...entry, id: "t2", template: { ...entry.template, draft: kpi("Second") }, submittedAt: "2026-11-03T09:00:00Z" });
    mount(mihai, stores, { gallery: true });
    await screen.findByText("Queued");
    expect(screen.queryByText("Second")).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });
});

describe("compared with the previous month", () => {
  const monthKpi = (better?: "up" | "down"): Draft =>
    ({
      kind: "spec",
      body: {
        component: "kpi",
        title: { en: "Pieces this month" },
        data: { scan: "sales", where: [["month", "=", { param: "month" }]], measures: [{ sum: "qty_pieces", as: "pieces" }], limit: 1 },
        params: { month: { bind: "host.context.month" } },
        encode: { value: "pieces", format: "number", compare: { field: "month", by: "month", ...(better ? { better } : {}) } },
      },
      manifest: { reads: ["sales"], acts: [] },
      placement: { slot: "month.below-table" },
    }) as unknown as Draft;

  async function show(draft: Draft, month: string) {
    const artifacts = memoryArtifactStore();
    await artifacts.saveRevision(
      {
        id: "k",
        rev: 0,
        tenant: "stv-foods",
        owner: "ana",
        visibility: "private",
        status: "live",
        draft,
        contractVersion: "1",
        format: 1,
        createdAt: "2026-11-01",
        updatedAt: "2026-11-01",
        updatedBy: "ana",
      } as Artifact,
      null,
    );
    cleanup();
    render(
      <BisqueProvider
        config={contract}
        executor={memoryExecutor(() => seedStore({ today: DEMO_TODAY }), derivedResources)}
        store={artifacts}
        identity={ana}
        preferences={memoryPreferenceStore()}
        today={DEMO_TODAY}
      >
        <BisqueSlot id="month.below-table" context={{ month }} />
      </BisqueProvider>,
    );
    const card = (await screen.findByRole("heading", { name: "Pieces this month" })).closest("section")!;
    await waitFor(() => expect(card.querySelector(".bq-delta")).toBeTruthy());
    return card.querySelector(".bq-delta")! as HTMLElement;
  }

  const sum = async (month: string) => {
    const ex = memoryExecutor(() => seedStore({ today: DEMO_TODAY }), derivedResources);
    const r = await ex.run({ scan: "sales", where: [["month", "=", month]], measures: [{ sum: "qty_pieces", as: "p" }], limit: 1 }, { manifest: toManifest(contract) });
    return r.rows[0].p as number;
  };

  it("shows the change from the month before, with the earlier value", async () => {
    const [now, was] = [await sum("2026-10-01"), await sum("2026-09-01")];
    expect(now).toBeGreaterThan(0);
    expect(was).toBeGreaterThan(0);
    const delta = await show(monthKpi(), "2026-10-01");
    const pct = Math.abs(((now - was) / was) * 100);
    expect(delta.textContent).toContain(now > was ? "▲" : "▼");
    expect(delta.textContent).toContain(`${pct.toLocaleString("en", { maximumFractionDigits: pct < 10 ? 1 : 0 })}%`);
    expect(delta.textContent).toContain(`vs previous month · ${was.toLocaleString("en")}`);
    expect(delta.className).toContain(now > was ? "bq-good" : "bq-bad");
  });

  it("reads a rise as bad news when the view says lower is better", async () => {
    const [now, was] = [await sum("2026-10-01"), await sum("2026-09-01")];
    const delta = await show(monthKpi("down"), "2026-10-01");
    expect(delta.className).toContain(now > was ? "bq-bad" : "bq-good");
  });

  it("says so when the earlier period has no value, and counts percentages in points", () => {
    const spec = monthKpi().body as Extract<Draft["body"], { component: "kpi" }>;
    const base = { spec, columns: {}, locale: "en", defaultLocale: "en", palette: [] };
    const { container, rerender } = render(<Kpi {...base} rows={[{ pieces: 120 }]} previous={[{ pieces: null }]} />);
    expect(container.querySelector(".bq-delta")?.textContent).toBe("vs previous month: nothing to compare with");
    rerender(<Kpi {...base} spec={{ ...spec, encode: { ...spec.encode, format: "percent" } }} rows={[{ pieces: 42 }]} previous={[{ pieces: 40 }]} />);
    expect(container.querySelector(".bq-delta")?.textContent).toMatch(/▲\s*up 2 pts vs previous month · 40%$/);
  });
});
