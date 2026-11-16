import { expect, test } from "./helpers";

/** Ana's saved view: pieces sold in the month tab's month, compared with the month before. */
const view = {
  id: "a_pieces",
  rev: 1,
  tenant: "stv-foods",
  owner: "ana",
  ownerName: "Ana",
  visibility: "private",
  status: "live",
  contractVersion: "1.0.0",
  format: 1,
  createdAt: "2026-11-01T09:00:00Z",
  updatedAt: "2026-11-01T09:00:00Z",
  updatedBy: "ana",
  draft: {
    kind: "spec",
    body: {
      component: "kpi",
      title: { en: "Pieces this month", ro: "Bucăți luna aceasta" },
      data: { scan: "sales", where: [["month", "=", { param: "month" }]], measures: [{ sum: "qty_pieces", as: "pieces" }], limit: 1 },
      params: { month: { bind: "host.context.month" } },
      encode: { value: "pieces", format: "number", compare: { field: "month", by: "month" } },
    },
    manifest: { reads: ["sales"], acts: [] },
    placement: { slot: "month.below-table" },
  },
};

test("a number compared with last month, published by a member, approved by an admin, added by the admin", async ({ page, context }) => {
  await page.addInitScript((v) => {
    if (!localStorage.getItem("bisque.demo.artifacts"))
      localStorage.setItem(
        "bisque.demo.artifacts",
        JSON.stringify({ artifacts: [v], revisions: [{ id: v.id, rev: 1, draft: v.draft, visibility: v.visibility, updatedAt: v.updatedAt, updatedBy: v.updatedBy }] }),
      );
  }, view);
  await page.goto("/");
  const card = page.locator("[data-bisque-artifact=a_pieces]");
  await expect(card.getByRole("heading", { name: "Pieces this month" })).toBeVisible();
  // The month tab drives both periods: October against September.
  await expect(card.locator(".bq-delta")).toContainText(/[▲▼▬].*vs previous month · [\d,]+/);
  const october = await card.locator(".bq-delta").textContent();
  await page.getByRole("tab", { name: /Sep/ }).click();
  await expect(card.locator(".bq-delta")).not.toHaveText(october!);

  // Ana sends it for review.
  await card.getByRole("button", { name: "Artifact menu" }).click();
  await card.getByRole("menuitem", { name: "Publish as template…" }).click();
  await card.getByRole("button", { name: "Send for review" }).click();
  await expect(page.locator(".bq-toasts")).toContainText("Sent for review: Pieces this month");

  // Mihai, an admin, sees one waiting, approves it, then adds it as his own.
  await context.addCookies([{ name: "demo_user", value: "mihai", url: page.url() }]);
  await page.reload();
  await page.getByLabel("Language").selectOption("en");
  await expect(page.getByRole("button", { name: /Templates\s*1/ })).toBeVisible();
  await page.getByRole("button", { name: /Templates/ }).click();
  const queue = page.getByRole("region", { name: "Templates" });
  await expect(queue.getByRole("heading", { name: /Waiting for review/ })).toBeVisible();
  await queue.getByRole("button", { name: "Preview" }).click();
  await expect(queue.locator(".bq-tpl-preview .bq-kpi")).toBeVisible();
  await queue.getByRole("button", { name: "Approve" }).click();
  await expect(page.locator(".bq-toasts")).toContainText("Approved: Pieces this month");
  await queue.getByRole("button", { name: "Add" }).click();
  await expect(page.locator(".bq-toasts")).toContainText("Added from templates: Pieces this month");

  await page.getByRole("button", { name: "Month" }).click();
  const mine = page.locator(".bq-card", { hasText: "Pieces this month" });
  await expect(mine).toHaveCount(1);
  await expect(mine.locator(".bq-delta")).toBeVisible();
});
