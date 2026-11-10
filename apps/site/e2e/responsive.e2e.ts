import { expect, test } from "./helpers";

const PAGES = ["/", "/signup", "/login", "/docs", "/docs/quickstart", "/docs/contract", "/docs/tokens", "/docs/react", "/docs/review", "/docs/security", "/docs/operations"];

for (const width of [320, 375, 768, 1280]) {
  test(`nothing overflows sideways at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    for (const path of PAGES) {
      await page.goto(path);
      await expect(page.locator("main h1").first()).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${path} at ${width}px`).toBeLessThanOrEqual(0);
    }
  });
}

test("on a phone the dashboard fits and the docs menu opens", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Sam");
  await page.getByLabel("Work email").fill("sam@example.com");
  await page.getByLabel("Company or project").fill("Fernhill");
  await page.getByLabel("Password", { exact: true }).fill("not-a-real-password");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("link", { name: "Add an app" }).click();
  await page.getByLabel("App name").fill("A rather long product name for a phone");
  await page.getByRole("button", { name: "Create app" }).click();
  await page.getByRole("button", { name: "Reveal" }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  await page.goto("/docs");
  await expect(page.locator(".docs-side")).toBeHidden();
  await page.locator(".docs-menu summary").click();
  await page.locator(".docs-menu").getByRole("link", { name: "Security" }).click();
  await expect(page).toHaveURL(/\/docs\/security$/);
});
