import { expect, expectSettled, test } from "./helpers";

test.beforeEach(async ({ page }) => {
  await page.goto("/playground.html");
  await expect(page.getByRole("heading", { name: "Bisque playground" })).toBeVisible();
});

const draftPanel = (page: import("@playwright/test").Page) => page.getByRole("region", { name: "Draft" });
const previewPanel = (page: import("@playwright/test").Page) => page.getByRole("region", { name: "Preview" });

test("a prompt becomes a validated draft with a stable preview, and diagnostics can be sent", async ({ page }) => {
  await page.getByRole("button", { name: /^Sankey of each product/ }).click();
  await expect(draftPanel(page).getByText("from the conductor")).toBeVisible();
  await expect(draftPanel(page).getByText(/✓ Passes/)).toBeVisible();
  await expect(draftPanel(page).getByText("Sales flow: key account → product", { exact: true })).toBeVisible();
  await expect(page.locator(".pg-preview svg path").first()).toBeVisible();

  // Guards the render loop this page once had: the preview must stop changing.
  await expectSettled(page, ".pg-preview");

  await previewPanel(page).getByRole("button", { name: "Send to conductor" }).click();
  await expect(previewPanel(page).getByText("Conductor: ok")).toBeVisible();
});

test("a draft broken by hand is rejected with its problems, and the preview clears", async ({ page }) => {
  await page.getByLabel("Load an example draft").selectOption("sankey");
  await expect(draftPanel(page).getByText(/✓ Passes/)).toBeVisible();

  const editor = page.getByLabel("Draft JSON");
  const draft = JSON.parse(await editor.inputValue());
  draft.body.title.en = "see https://evil.example";
  await editor.fill(JSON.stringify(draft));

  await expect(draftPanel(page).getByText("edited by hand")).toBeVisible();
  await expect(draftPanel(page).getByText(/✗ Rejected/)).toBeVisible();
  await expect(draftPanel(page).getByText("body.title.en")).toBeVisible();
  await expect(page.locator(".pg-preview svg")).toHaveCount(0);

  await editor.fill("{ not json");
  await expect(draftPanel(page).getByText(/^JSON:/)).toBeVisible();
});

test("live actions run an intent through the host confirm, and the inspector records them", async ({ page }) => {
  await page.getByLabel("Load an example draft").selectOption("expiring");
  await previewPanel(page).getByLabel("Live actions").check();
  await page
    .locator(".pg-preview")
    .getByRole("button", { name: /^Create drafts/ })
    .click();

  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Create campaign draft");
  await dialog.locator(".bq-primary").click();
  await expect(page.locator(".bq-toasts").getByRole("button", { name: "Undo" })).toBeVisible();

  await page.getByRole("button", { name: /^Inspector · / }).click();
  const drawer = page.getByRole("region", { name: "Bisque inspector" });
  await drawer.getByRole("tab", { name: "Intents" }).click();
  await expect(drawer.getByRole("button", { name: /campaign\.draft · playground/ }).first()).toBeVisible();
});

test("a role change re-checks the draft as the new user, on a fresh session token", async ({ page }) => {
  await page.getByLabel("Load an example draft").selectOption("sankey");
  await expect(draftPanel(page).getByText("as member")).toBeVisible();
  await page.getByLabel("Signed in as").selectOption("mihai");
  // Each user gets their own Workbench, so the draft starts empty for them.
  await page.getByRole("button", { name: /^Sankey of each product/ }).click();
  await expect(draftPanel(page).getByText(/✓ Passes/)).toBeVisible();
  await expect(draftPanel(page).getByText("as admin")).toBeVisible();

  await page.getByRole("button", { name: /^Inspector · / }).click();
  await expect(page.getByRole("region", { name: "Bisque inspector" }).getByText("session token → mihai (admin)")).toBeVisible();
});

test("Save to demo puts the draft on the demo page", async ({ page }) => {
  await page.getByLabel("Load an example draft").selectOption("expiring");
  await previewPanel(page).getByRole("button", { name: "Save to demo" }).click();
  await expect(previewPanel(page).getByText(/^Saved as /)).toBeVisible();

  await page.getByRole("link", { name: "← 4caster demo" }).click();
  await expect(page.getByRole("button", { name: "Expiring → drafts" })).toBeVisible();
});
