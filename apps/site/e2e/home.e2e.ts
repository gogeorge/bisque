import { expect, test } from "./helpers";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
});

test("explains itself and leads to the guide, the code and a person", async ({ page }) => {
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByText("Sign-up and login are simulated")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "GitHub" }).first()).toHaveAttribute("href", /^https:\/\/github\.com\//);
  await expect(page.getByRole("link", { name: /^Write to / })).toHaveAttribute("href", /^mailto:/);
  await page.getByRole("link", { name: "Your first contract in 10 minutes" }).first().click();
  await expect(page).toHaveURL(/\/docs\/first-contract$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("first contract");
});

test("the dashboard preview still says its accounts are simulated", async ({ page }) => {
  await page.goto("/signup");
  await expect(page.getByText("Sign-up and login are simulated")).toBeVisible();
});

test("the demo draws each answer with the real renderer", async ({ page }) => {
  const browser = page.getByRole("region", { name: "In the user's browser" });
  await expect(browser.locator("svg").first()).toBeVisible();

  await page.getByRole("button", { name: "Which products does each account buy?" }).click();
  await expect(browser.getByRole("heading", { name: "Accounts → products" })).toBeVisible();
  await expect(browser.locator("svg path").first()).toBeVisible();

  await page.getByRole("button", { name: "Top three products by units" }).click();
  await expect(browser.getByRole("table")).toBeVisible();
  await expect(browser.getByRole("row")).toHaveCount(4);
});

test("the request crossing the boundary holds no order records, and the shown hash is real", async ({ page }) => {
  const json = page.locator(".demo-json");
  await expect(json).toContainText('"hash": "');
  await expect(json).not.toContainText('"hash": "…"');
  const request = JSON.parse((await json.textContent()) ?? "");
  expect(Object.keys(request).sort()).toEqual(["context", "contract", "history", "prompt", "sharedValues"]);
  expect(Object.keys(request.sharedValues)).toEqual(["accounts.name"]);
  expect(JSON.stringify(request)).not.toMatch(/revenue"|units"|Rye loaf/);

  await page.getByRole("button", { name: "Sent back" }).click();
  await expect(json).toContainText('"kind": "spec"');
});
