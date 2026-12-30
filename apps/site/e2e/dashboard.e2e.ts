import type { Page } from "@playwright/test";
import { expect, test } from "./helpers";

async function signUpAt(page: Page, url: string) {
  await page.goto(url);
  await page.getByLabel("Your name").fill("Sam Rivera");
  await page.getByLabel("Work email").fill("sam@example.com");
  await page.getByLabel("Company or project").fill("Fernhill");
  await page.getByLabel("Password", { exact: true }).fill("not-a-real-password");
  await page.getByRole("button", { name: "Create account" }).click();
}

const tab = (page: Page, name: string) => page.getByRole("navigation", { name: "App sections" }).getByRole("link", { name, exact: true });
const saveBar = (page: Page) => page.getByRole("region", { name: "Unsaved changes" });

async function signReview(page: Page) {
  await page.getByRole("region", { name: "shared with model" }).getByLabel("Confirmed").check();
  await page.getByRole("button", { name: "Sign the review" }).click();
  await expect(page.getByText(/^Signed by Sam Rivera for contract/)).toBeVisible();
}

test("from the playground to a pushed contract, through sign-up", async ({ page }) => {
  // The playground's contract follows the visitor into their first app.
  await page.goto("/playground?step=review");
  await page.getByRole("region", { name: "shared with model" }).getByLabel("Confirmed").check();
  await page.getByLabel("Your name or email").fill("Sam Rivera");
  await page.getByRole("button", { name: "Sign the review" }).click();
  // The site no longer links to the preview's sign-up, but a signed contract still comes along.
  await page.goto(`/signup?next=${encodeURIComponent("/dashboard/new?from=playground")}`);
  await expect(page).toHaveURL(/\/signup\?next=/);
  await page.getByLabel("Your name").fill("Sam Rivera");
  await page.getByLabel("Work email").fill("sam@example.com");
  await page.getByLabel("Company or project").fill("Fernhill");
  await page.getByLabel("Password", { exact: true }).fill("short");
  await expect(page.getByText(/Too short: 3 more characters/)).toBeVisible();
  await page.getByLabel("Password", { exact: true }).fill("not-a-real-password");
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page.getByRole("heading", { name: "Add your first app" })).toBeVisible();
  await expect(page.getByLabel("The one in your playground")).toBeChecked();
  await page.getByLabel("App name").fill("Fernhill Orders");
  await page.getByRole("button", { name: "Create app" }).click();

  // A new contract under the app's own id needs its own signature before a push.
  await expect(page).toHaveURL(/\/dashboard\/apps\/fernhill-orders\/contract$/);
  await expect(page.getByText("fernhill-orders 1.0.0: 3 resources, 2 actions, 1 slot")).toBeVisible();
  const push = page.getByRole("button", { name: "Push 1.0.0" });
  await expect(push).toBeDisabled();
  await expect(page.getByText("Sign the review first. This app requires a signed review.")).toBeVisible();
  await expect(page.getByLabel("Your name or email")).toHaveValue("Sam Rivera");
  await signReview(page);
  await push.click();
  await expect(page.getByText("✓ Version 1.0.0 is live, pushed by Sam Rivera.")).toBeVisible();

  await tab(page, "Overview").click();
  await expect(page.getByText("7 of 7 done")).toHaveCount(0);
  await expect(page.getByLabel("Read and sign the review sheet")).toBeChecked();
  await expect(page.getByLabel("Push the contract")).toBeChecked();

  // Narrowing a role changes the contract: the review and push go stale until a new version is signed.
  await tab(page, "Permissions").click();
  const member = page.locator(".role-card").nth(2);
  await member.getByRole("group", { name: "Can read" }).getByLabel("Only some").check();
  await member.getByRole("group", { name: "Can read" }).getByLabel("orders").check();
  await member.getByRole("group", { name: "Can do" }).getByLabel("No actions").check();
  await expect(page.getByText("These changes change the contract")).toBeVisible();
  await expect(page.locator(".code-panel pre")).toContainText('member: { reads: ["accounts", "orders"], intents: [], workspace: false },');
  await saveBar(page).getByRole("button", { name: "Save changes" }).click();
  await expect(saveBar(page)).toHaveCount(0);

  await tab(page, "Contract").click();
  await expect(page.getByText("Version 1.0.0 was already pushed with a different contract.")).toBeVisible();
  await page.getByRole("button", { name: "Bump to 1.0.1" }).click();
  await signReview(page);
  await page.getByRole("button", { name: "Push 1.0.1" }).click();
  await expect(page.getByText("✓ Version 1.0.1 is live")).toBeVisible();
  await expect(page.locator(".push-table tbody tr")).toHaveCount(2);

  await tab(page, "Activity").click();
  await expect(page.locator(".activity li").first()).toContainText("Sam Rivera pushed contract 1.0.1");
  await expect(page.locator(".activity")).toContainText("changed permissions");
});

test("features and limits write config, and invalid settings can't be saved", async ({ page }) => {
  await signUpAt(page, "/signup");
  await page.getByRole("link", { name: "Add an app" }).first().click();
  await page.getByLabel("App name").fill("Orders");
  await page.getByRole("button", { name: "Create app" }).click();

  await tab(page, "Features").click();
  await page.getByRole("switch", { name: "Automations" }).check();
  await page.getByLabel("Scheduler runs").selectOption("hour");
  await page.getByLabel("Time zone").selectOption("Europe/Bucharest");
  await page.getByLabel("in-app inbox").check();
  await page.getByLabel("email").uncheck();
  await page.getByLabel("in-app inbox").uncheck();
  await expect(saveBar(page)).toContainText("Automations need at least one channel.");
  await expect(saveBar(page).getByRole("button", { name: "Save changes" })).toBeDisabled();
  await page.getByLabel("email").check();
  await page.getByLabel("OpenAI").check();
  await page.locator(".code-panel").getByRole("button", { name: "conductor route" }).click();
  await expect(page.locator(".code-panel pre")).toContainText("fallbackProvider([");
  await saveBar(page).getByRole("button", { name: "Save changes" }).click();
  await page.reload();
  await expect(page.getByRole("switch", { name: "Automations" })).toBeChecked();
  await expect(page.getByLabel("Time zone")).toHaveValue("Europe/Bucharest");

  await tab(page, "Limits").click();
  await page.getByLabel("Requests a minute, per user").fill("0");
  await expect(page.getByText("A whole number from 1 to 1,000.")).toBeVisible();
  await page.getByLabel("Requests a minute, per user").fill("12");
  await expect(page.locator(".code-panel pre")).toContainText("BISQUE_LIMIT_USER_PER_MINUTE=12");
  await saveBar(page).getByRole("button", { name: "Discard" }).click();
  await expect(page.getByLabel("Requests a minute, per user")).toHaveValue("20");

  // Production turns signatures on for good and refuses http origins.
  await tab(page, "Settings").click();
  await page.getByLabel("Production").check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/A production app only accepts https origins/)).toBeVisible();
  await page.getByLabel("Allowed origins").fill("https://orders.example.com");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Saved");
  await tab(page, "Permissions").click();
  await expect(page.getByRole("switch", { name: "Require a signed review" })).toBeDisabled();
  await expect(page.getByRole("switch", { name: "Require a signed review" })).toBeChecked();
});

test("team, profile, notifications, and deleting the account", async ({ page }) => {
  await signUpAt(page, "/signup");
  await expect(page.getByRole("heading", { name: "Welcome, Sam" })).toBeVisible();
  await page.getByRole("navigation", { name: "Dashboard" }).getByRole("link", { name: "Team" }).click();

  await page.getByLabel("Email").fill("sam@example.com");
  await page.getByRole("button", { name: "Send invitation" }).click();
  await expect(page.getByText("That's you. You're already the owner.")).toBeVisible();
  await page.getByLabel("Email").fill("dana@example.com");
  await page.getByLabel("Name (optional)").fill("Dana Park");
  await page.getByLabel("Role", { exact: true }).selectOption("viewer");
  await expect(page.getByText("Reads apps and settings. Can't see secret keys.")).toBeVisible();
  await page.getByRole("button", { name: "Send invitation" }).click();
  await expect(page.getByRole("status")).toHaveText("Invited dana@example.com.");
  await page.getByLabel("Role for Dana Park").selectOption("admin");
  await page.reload();
  await expect(page.getByLabel("Role for Dana Park")).toHaveValue("admin");
  const matrix = page.locator(".matrix");
  await expect(
    matrix
      .getByRole("row", { name: /Reveal and copy secret keys/ })
      .getByRole("cell")
      .nth(3),
  ).toHaveText("–No");

  await page.getByRole("navigation", { name: "Dashboard" }).getByRole("link", { name: "Account" }).click();
  await page.getByLabel("Company or project").fill("Fernhill Ltd");
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect(page.getByText("Fernhill Ltd", { exact: true })).toBeVisible();
  await page.getByRole("switch", { name: "Weekly usage" }).check();
  await page.getByLabel("Current password").fill("not-a-real-password");
  await page.getByLabel("New password", { exact: true }).fill("another-long-one");
  await page.getByLabel("Repeat the new password").fill("different");
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("This doesn't match the new password.")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("switch", { name: "Weekly usage" })).toBeChecked();

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download as JSON" }).click();
  expect((await download).suggestedFilename()).toBe("fernhill-ltd-export.json");

  await page.getByRole("button", { name: "Delete account…" }).click();
  await page.getByLabel("Type sam@example.com to confirm").fill("nope");
  await page.getByRole("button", { name: "Delete my account" }).click();
  await expect(page.getByText("Type sam@example.com to confirm.")).toBeVisible();
  await page.getByLabel("Type sam@example.com to confirm").fill("sam@example.com");
  await page.getByRole("button", { name: "Delete my account" }).click();
  await expect(page).toHaveURL(/localhost:\d+\/$/);
  await page.goto("/login");
  await page.getByLabel("Email").fill("sam@example.com");
  await page.getByLabel("Password", { exact: true }).fill("anything");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByText("No account in this browser uses that email.")).toBeVisible();
});

for (const width of [320, 375]) {
  test(`every dashboard page fits at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await signUpAt(page, "/signup?next=%2Fdashboard%2Fnew");
    await page.getByLabel("App name").fill("Orders");
    await page.getByRole("button", { name: "Create app" }).click();
    for (const path of ["", "/contract", "/permissions", "/features", "/limits", "/activity", "/settings"]) {
      await page.goto(`/dashboard/apps/orders${path}`);
      await expect(page.getByRole("heading", { name: "Orders", level: 1 })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), path || "overview").toBeLessThanOrEqual(0);
    }
    for (const path of ["/dashboard", "/dashboard/team", "/dashboard/account"]) {
      await page.goto(path);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), path).toBeLessThanOrEqual(0);
    }
  });
}
