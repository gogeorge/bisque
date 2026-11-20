import { askComposer, expect, expectSettled, test } from "./helpers";

test.beforeEach(async ({ page }) => {
  await page.goto("./");
  await expect(page.getByRole("heading", { name: "Month" })).toBeVisible();
});

test("Flow A: propose, preview, refine, apply, then open a product from the chart by keyboard", async ({ page }) => {
  await page.getByRole("button", { name: "✦ Add with AI" }).click();
  await askComposer(page, "Sankey of each product's % of sales by key account");

  const card = page.locator(".bq-proposal").last();
  await expect(card.getByText("Sales flow: key account → product")).toBeVisible();
  await expect(card.locator(".bq-preview svg path").first()).toBeVisible();
  await expectSettled(page, ".bq-sheet");

  await askComposer(page, "only Alder and Brightway, in pieces");
  const refined = page.locator(".bq-proposal").last();
  await expect(refined.getByText("Pieces flow: Alder and Brightway → product", { exact: true })).toBeVisible();
  await refined.getByRole("button", { name: "Apply" }).click();

  // Saved below the table, and the toast offers undo.
  await expect(page.locator(".bq-sheet")).toHaveCount(0);
  const mark = page.locator(".bq-slot svg [role=button]").first();
  await expect(mark).toBeVisible();
  await expect(page.locator(".bq-toasts").getByRole("button", { name: "Undo" })).toBeVisible();

  // Chart marks are real controls: Enter opens the host's own product panel.
  await mark.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("aside.detail")).toBeVisible();
});

test("Flow B: one host confirm for a batch, native campaigns appear, undo removes them", async ({ page }) => {
  await page.getByRole("button", { name: "+ Add a page" }).click();
  await askComposer(page, "Draft a 10% campaign for every product with lots expiring in 30 days");
  await page.locator(".bq-proposal").last().getByRole("button", { name: "Apply" }).click();

  await page.getByRole("button", { name: "Expiring → drafts" }).click();
  await page.getByRole("button", { name: /^Create drafts \(\d+\)$/ }).click();

  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Create campaign draft");
  await dialog.locator(".bq-primary").click();
  await expect(dialog).toHaveCount(0);
  // Applying the page left its own toast, so pick the one for this batch.
  const undo = page.locator(".bq-toast", { hasText: /× \d+ ✓/ }).getByRole("button", { name: "Undo" });
  await expect(undo).toBeVisible();

  await page.getByRole("button", { name: "Campaigns", exact: true }).click();
  await expect(page.getByRole("cell", { name: /^Clearance / }).first()).toBeVisible();

  await undo.click();
  await expect(page.getByRole("cell", { name: /^Clearance / })).toHaveCount(0);
});

test("limits are explained, not attempted", async ({ page }) => {
  await page.getByRole("button", { name: "✦ Add with AI" }).first().click();
  await askComposer(page, "delete all orders from last month");
  await expect(page.locator(".bq-sheet")).toContainText("cannot delete orders");
  await expect(page.locator(".bq-proposal")).toHaveCount(0);
});

test("an automation: propose, apply, run, and its message lands in the inbox", async ({ page }) => {
  await page.getByRole("button", { name: "✦ Add with AI" }).first().click();
  await askComposer(page, "add a note to each expiring lot, then email me expiring lots every Monday");
  const card = page.locator("[data-bisque-automation-proposal]");
  await expect(card).toContainText("Every Monday morning, checks: stock lots");
  await expect(card).toContainText("Then sends you the rows it handled by the demo inbox");
  await expect(card).toContainText(/Matches today: \d+/);
  await card.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByText(/^Automation saved: Note and report lots/)).toBeVisible();
  await expect(page.locator(".bq-sheet")).toHaveCount(0);

  await page.getByRole("button", { name: "Automations", exact: true }).click();
  const saved = page.locator("[data-automation]");
  await expect(saved).toHaveCount(1);
  await expect(saved).toContainText("Last run: never");
  await saved.getByRole("button", { name: "Run now" }).click();
  await expect(saved).toContainText(/Last run: .* · sent \(\d+\)/);
  const message = page.locator(".inbox-item").first();
  await expect(message.getByRole("columnheader", { name: "expiry date" })).toBeVisible();
  await expect(message.locator("tbody tr").first()).toBeVisible();

  // Every lot is now reported, so a second run has nothing new to send.
  await saved.getByRole("button", { name: "Run now" }).click();
  await expect(saved).toContainText("· quiet (0)");
  await expect(page.locator(".inbox-item")).toHaveCount(1);
});

test("the inspector shows the traffic of a proposal and its custody check", async ({ page }) => {
  await page.getByRole("button", { name: "✦ Add with AI" }).click();
  await askComposer(page, "Sankey of each product's % of sales by key account");
  await expect(page.locator(".bq-proposal")).toBeVisible();

  await page.getByRole("button", { name: /^Inspector · / }).click();
  const drawer = page.getByRole("region", { name: "Bisque inspector" });
  await expect(drawer.getByText("custody ✓", { exact: true })).toBeVisible();
  await expect(drawer.getByText("session token → ana (member)")).toBeVisible();

  await drawer.getByRole("button", { name: /propose/ }).click();
  await expect(drawer.getByText("passes the host's validator (member)")).toBeVisible();
  await drawer.getByRole("tab", { name: /Custody/ }).click();
  await expect(drawer.getByText("No record values outside the prompt and history.")).toBeVisible();
  await expect(drawer.getByText(/distinctive numbers/)).toBeVisible();
});

test.describe("signed out", () => {
  // The browser itself logs the refused request; the test is about what the user is told.
  test.use({ expectedConsole: [/status of 401/] });

  test("a refused token route is reported in the composer", async ({ page }, info) => {
    test.skip(info.project.name === "hosted", "the hosted demo mints tokens in the page, so there is no route to refuse");
    await page.route("**/api/bisque/token", (route) => route.fulfill({ status: 401 }));
    await page.getByRole("button", { name: "✦ Add with AI" }).click();
    await askComposer(page, "anything");
    await expect(page.locator(".bq-sheet")).toContainText("token route returned 401");
  });
});

test("the hosted copy says what it is, and the note stays closed", async ({ page }, info) => {
  const intro = page.getByRole("note");
  if (info.project.name !== "hosted") return expect(intro).toHaveCount(0);
  await expect(intro).toContainText("This is 4caster, a sample sales app");
  await intro.getByRole("button", { name: "Close" }).click();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Month" })).toBeVisible();
  await expect(intro).toHaveCount(0);
});

test("the composer says what it sent, takes a rating for the host, and lets the last prompt be edited", async ({ page }) => {
  await page.getByRole("button", { name: "✦ Add with AI" }).click();
  await askComposer(page, "Sankey of each product's % of sales by key account");
  await expect(page.locator(".bq-proposal").last().getByText("Sales flow: key account → product")).toBeVisible();

  await page.getByText("What was sent to the assistant").click();
  const sent = page.locator(".bq-disclosure");
  await expect(sent).toContainText("Page context: month = 2026-10-01");
  await expect(sent).toContainText("None of your records");

  await page.locator(".bq-sheet").getByRole("button", { name: "Good reply" }).click();
  await expect(page.locator(".bq-sheet").getByText("Thanks for the feedback")).toBeVisible();

  await page.locator(".bq-sheet").getByRole("button", { name: "Edit" }).click();
  await expect(page.getByLabel("Describe a view or a tool…")).toHaveValue("Sankey of each product's % of sales by key account");
  await expect(page.locator(".bq-proposal")).toHaveCount(0);

  await page.locator(".bq-sheet").getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: /Inspector/ }).click();
  await expect(page.getByText(/👍 proposal · “Sankey of each product/)).toBeVisible();
});
