import type { Page } from "@playwright/test";
import { expect, test } from "./helpers";

async function signUp(page: Page) {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Sam Rivera");
  await page.getByLabel("Work email").fill("sam@example.com");
  await page.getByLabel("Company or project").fill("Fernhill");
  await page.getByLabel("Password", { exact: true }).fill("not-a-real-password");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Your apps" })).toBeVisible();
}

async function addApp(page: Page, name = "Fernhill Orders") {
  await page.getByRole("link", { name: "Add an app" }).first().click();
  await page.getByLabel("App name").fill(name);
  await page.getByRole("button", { name: "Create app" }).click();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
}

test("sign-up shows errors at the fields and focuses the first", async ({ page }) => {
  await page.goto("/signup");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText("Enter your name.")).toBeVisible();
  await expect(page.getByLabel("Your name")).toBeFocused();
  await expect(page.getByLabel("Your name")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("Use at least 8 characters.")).toBeVisible();
});

test("the password never reaches storage", async ({ page }) => {
  await signUp(page);
  const stored = await page.evaluate(() => JSON.stringify(localStorage));
  expect(stored).toContain("sam@example.com");
  expect(stored).not.toContain("not-a-real-password");
});

test("the dashboard needs a login, and login returns to the page asked for", async ({ page }) => {
  await signUp(page);
  await addApp(page);
  const appUrl = new URL(page.url()).pathname;

  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto(appUrl);
  await expect(page).toHaveURL(/\/login\?next=/);

  await page.getByLabel("Email").fill("nobody@example.com");
  await page.getByLabel("Password", { exact: true }).fill("x");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByText("No account in this browser uses that email.")).toBeVisible();

  await page.getByLabel("Email").fill("SAM@example.com");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(new RegExp(`${appUrl}$`));
});

test("login ignores a redirect to another site", async ({ page }) => {
  await signUp(page);
  await page.getByRole("button", { name: "Log out" }).click();
  await page.goto("/login?next=//evil.example");
  await page.getByLabel("Email").fill("sam@example.com");
  await page.getByLabel("Password", { exact: true }).fill("anything");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/localhost:\d+\/dashboard$/);
});

test("an app has keys, a checklist that persists, and a docs link for each step", async ({ page }) => {
  await signUp(page);
  await addApp(page);

  // The secret stays masked until asked for.
  const secret = page.locator(".key-row", { hasText: "SECRET_KEY" }).locator(".key-value");
  await expect(secret).not.toContainText(/sk_fake_[0-9a-f]{20}/);
  await page.getByRole("button", { name: "Reveal" }).click();
  await expect(secret).toContainText(/sk_fake_[0-9a-f]{48}/);

  await page.getByRole("button", { name: "Copy as .env" }).click();
  await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
  const env = await page.evaluate(() => navigator.clipboard.readText());
  expect(env).toContain("APP=fernhill-orders");
  expect(env).toMatch(/SECRET_KEY=sk_fake_/);

  await page.getByLabel("Scaffold and install").check();
  await expect(page.getByText("1 of 7 done")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Scaffold and install")).toBeChecked();

  // Contract, review and push are checked by the dashboard, so they link to the Contract tab instead.
  await expect(page.getByLabel("Draft the contract")).toBeDisabled();
  await page.getByRole("link", { name: "How" }).nth(2).click();
  await expect(page).toHaveURL(/\/docs\/quickstart#add-the-token-route$/);
  await expect(page.getByRole("heading", { name: "Add the token route" })).toBeInViewport();
});

test("bad origins are refused, and deleting asks first", async ({ page }) => {
  await signUp(page);
  await page.getByRole("link", { name: "Add an app" }).click();
  await page.getByLabel("App name").fill("One");
  await page.getByLabel("Allowed origins").fill("http://insecure.example");
  await page.getByRole("button", { name: "Create app" }).click();
  await expect(page.getByText(/Not a valid origin: http:\/\/insecure\.example/)).toBeVisible();
  await expect(page.getByLabel("Allowed origins")).toBeFocused();

  await page.getByLabel("Allowed origins").fill("https://app.example.com");
  await page.getByRole("button", { name: "Create app" }).click();
  await page.getByRole("navigation", { name: "App sections" }).getByRole("link", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Delete app" }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("heading", { name: "One", level: 1 })).toBeVisible();

  // Deleting needs the app's id typed in.
  await page.getByRole("button", { name: "Delete app" }).click();
  const confirm = page.getByRole("button", { name: "Delete app" });
  await expect(confirm).toBeDisabled();
  await page.getByLabel("App id").fill("one");
  await confirm.click();
  await expect(page.getByRole("heading", { name: "Welcome, Sam" })).toBeVisible();
});
