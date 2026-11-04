import { expect, test } from "./helpers";

test("moves between pages without a reload, and copies code", async ({ page }) => {
  await page.goto("/docs");
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { marker: boolean }).marker = true;
  });

  await page.locator(".docs-side").getByRole("link", { name: "Quickstart" }).click();
  await expect(page.getByRole("heading", { name: "Quickstart", level: 1 })).toBeVisible();
  await expect(page).toHaveTitle(/^Quickstart · Docs/);

  // A link inside rendered markdown.
  await page.locator(".prose").getByRole("link", { name: "The contract" }).click();
  await expect(page.getByRole("heading", { name: "The contract", level: 1 })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { marker?: boolean }).marker)).toBe(true);

  await page.locator(".prose button[data-copy]").first().click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("defineBisque");
});

test("deep links land on their section, and the back button works", async ({ page }) => {
  await page.goto("/docs/operations#responses");
  await expect(page.getByRole("heading", { name: "Responses" })).toBeInViewport();
  await page.locator(".docs-side").getByRole("link", { name: "Security" }).click();
  await expect(page).toHaveURL(/\/docs\/security$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/docs\/operations#responses$/);
});

test("an unknown page says so", async ({ page }) => {
  await page.goto("/docs/nope");
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await page.goto("/nope");
  await expect(page.getByRole("heading", { name: "This page doesn't exist" })).toBeVisible();
});
