import type { Page } from "@playwright/test";
import { expect, test } from "./helpers";

const nav = (page: Page) => page.getByRole("navigation", { name: "Main" });

async function signUp(page: Page) {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Sam Rivera");
  await page.getByLabel("Work email").fill("sam@example.com");
  await page.getByLabel("Company or project").fill("Fernhill");
  await page.getByLabel("Password").fill("not-a-real-password");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Your apps" })).toBeVisible();
}

test("the nav offers the playground only when logged in", async ({ page }) => {
  await page.goto("/");
  await expect(nav(page).getByRole("link", { name: "Playground" })).toHaveCount(0);

  await signUp(page);
  await nav(page).getByRole("link", { name: "Playground" }).click();
  await expect(page).toHaveURL(/\/playground$/);
  await expect(page).toHaveTitle(/^Playground · /);
  await expect(page.getByRole("heading", { name: "Playground", level: 1 })).toBeVisible();

  const browser = page.getByRole("region", { name: "In the user's browser" });
  await expect(browser.locator("svg").first()).toBeVisible();
  await page.getByRole("button", { name: "Top three products by units" }).click();
  await expect(browser.getByRole("table")).toBeVisible();

  await page.getByRole("button", { name: "Log out" }).click();
  await expect(nav(page).getByRole("link", { name: "Playground" })).toHaveCount(0);
});

test("the playground needs a login, and login returns to it", async ({ page }) => {
  await signUp(page);
  await page.getByRole("button", { name: "Log out" }).click();
  await page.goto("/playground");
  await expect(page).toHaveURL(/\/login\?next=%2Fplayground$/);

  await page.getByLabel("Email").fill("sam@example.com");
  await page.getByLabel("Password").fill("not-a-real-password");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/playground$/);
  await expect(page.getByRole("heading", { name: "Playground", level: 1 })).toBeVisible();
});

for (const width of [320, 375, 768]) {
  test(`the logged-in nav and playground fit at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await signUp(page);
    await nav(page).getByRole("link", { name: "Playground" }).click();
    await expect(page.getByRole("heading", { name: "Playground", level: 1 })).toBeVisible();
    await expect(nav(page).getByRole("button", { name: "Log out" })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });
}
