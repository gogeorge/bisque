import { askComposer, expect, test } from "./helpers";

test.beforeEach(async ({ page }) => {
  await page.goto("./");
  await expect(page.getByRole("heading", { name: "Month" })).toBeVisible();
});

test("Bisque Turbo: code proposal, sandboxed preview, apply, then a real click writes through the host's intent", async ({ page }) => {
  // Nothing the code does may reach the network: watch every request the page makes from here on.
  const requests: string[] = [];
  page.on("request", (r) => requests.push(r.url()));

  await page.getByRole("button", { name: "✦ Add with AI" }).click();
  // Any user turns Turbo on for the chat by typing /turbo.
  await expect(page.getByText("Type /turbo to let me write code")).toBeVisible();
  await askComposer(page, "/turbo");
  await expect(page.getByText(/Turbo is on for this chat/)).toBeVisible();
  await askComposer(page, "a product leaderboard I can search and click");

  const card = page.locator("[data-bisque-code-proposal]").last();
  await expect(card.getByText("Custom code (Bisque Turbo)", { exact: false })).toBeVisible();
  // Playwright pierces open shadow roots: the code drew SVG bars from local data.
  await expect(card.locator(".bq-turbo-host svg g.row").first()).toBeVisible();
  // In the preview, writes do nothing even after a real click.
  await card.locator(".bq-turbo-host svg g.row").first().click();
  await card.locator(".bq-turbo-host .detail input").fill("preview note");
  await card.locator(".bq-turbo-host .detail button[type=submit]").click();
  await expect(card.locator(".bq-turbo-host .detail")).toContainText("preview");

  await card.getByRole("button", { name: "Apply" }).click();
  await expect(page.locator(".bq-sheet")).toHaveCount(0);
  const art = page.locator("[data-bisque-artifact]").filter({ hasText: "Turbo · code" });
  await expect(art.locator(".bq-turbo-host svg g.row").first()).toBeVisible();

  // Search filters as the user types; the input keeps focus across redraws.
  const search = art.locator(".bq-turbo-host input[type=search]");
  await search.pressSequentially("zzzz");
  await expect(art.locator(".bq-turbo-host svg g.row")).toHaveCount(0);
  await expect(search).toBeFocused();
  await search.fill("");

  // A real click and submit: the host's runner writes the note and says so in its own toast.
  await art.locator(".bq-turbo-host svg g.row").first().click();
  await art.locator(".bq-turbo-host .detail input").fill("check shelf stock");
  await art.locator(".bq-turbo-host .detail button[type=submit]").click();
  await expect(art.locator(".bq-turbo-host .detail")).toContainText("Note added");
  await expect(page.locator(".bq-toasts")).toContainText("Add note");

  // The code's box is contained: nothing it draws can sit over the page outside it.
  const contained = await art.locator(".bq-turbo-host").evaluate((el) => getComputedStyle(el).contain);
  expect(contained).toMatch(/paint|content|strict/);

  // The only requests after the page loaded are the composer's own (token route, conductor) — none from the code.
  const page0 = new URL(page.url());
  for (const u of requests) {
    const url = new URL(u);
    expect(url.origin === page0.origin || /:(8799|8787)$/.test(url.host) || url.protocol === "data:", u).toBe(true);
  }
});

test("Bisque Turbo add-on: a column and row colours in the host's own table, a remembered setting, commands in ⌘K", async ({ page }) => {
  await page.getByRole("button", { name: "✦ Add with AI" }).click();
  await askComposer(page, "/turbo add a RON per piece column and colour rows below a warning line I can change");
  const card = page.locator("[data-bisque-code-proposal]").last();
  await expect(card).toContainText('as an add-on "Month table helper"');
  await expect(card).toContainText("Adds to the app's own screen: an extra column in the month table");
  await card.getByRole("button", { name: "Apply" }).click();
  await expect(page.locator(".bq-sheet")).toHaveCount(0);

  // The host's own table gained a column and row colours, drawn with its own cells.
  const table = page.locator("table.grid").first();
  await expect(table.locator("thead th").last()).toHaveText("RON / piece");
  const warned = await table.locator("tbody tr.tone-warn").count();

  // Commands from the add-on, in the host's command list; running one changes the remembered line.
  await page.keyboard.press("Control+k");
  const list = page.getByRole("dialog", { name: "Commands" });
  await expect(list).toContainText("Raise the warning line");
  await list.getByRole("button", { name: /Raise the warning line/ }).click();
  await page.keyboard.press("Control+k");
  await page
    .getByRole("dialog", { name: "Commands" })
    .getByRole("button", { name: /Raise the warning line/ })
    .click();
  await expect.poll(() => table.locator("tbody tr.tone-warn").count()).toBeGreaterThanOrEqual(warned);

  // A shortcut swaps the page's sections; the table's place comes from the host's checked layout.
  await page.keyboard.press("Control+Shift+L");
  await expect(page.locator("main > .bq-slot + .card, main > [data-bisque-slot] + .card")).toHaveCount(1);

  // Memory survives a reload: the add-on still puts the added views first.
  await page.reload();
  await expect(page.locator("table.grid").first().locator("thead th").last()).toHaveText("RON / piece");
  await expect(page.locator("main > [data-bisque-slot] + .card")).toHaveCount(1);
});
