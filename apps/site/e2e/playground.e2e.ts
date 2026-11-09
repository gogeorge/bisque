import type { Page } from "@playwright/test";
import { expect, test } from "./helpers";

const nav = (page: Page) => page.getByRole("navigation", { name: "Main" });
const steps = (page: Page) => page.getByRole("navigation", { name: "Walkthrough steps" });
const next = (page: Page, name: string) => page.locator(".wt-foot").getByRole("button", { name: `${name} →` });

test("the playground is open to everyone, from the nav and the home page", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Try it in the playground" }).first().click();
  await expect(page).toHaveURL(/\/playground$/);
  await expect(page).toHaveTitle(/^Playground · /);
  await expect(page.getByRole("heading", { name: "Add it to an app, in four steps", level: 1 })).toBeVisible();

  await page.goto("/docs");
  await nav(page).getByRole("link", { name: "Playground" }).click();
  await expect(page.getByRole("heading", { name: "Describe your data", level: 2 })).toBeVisible();
});

test("the walkthrough: fill the contract form, see the data, ask, review and sign", async ({ page }) => {
  await page.goto("/playground");
  const status = page.locator(".wt-status");
  await expect(status).toContainText("A valid contract. 3 resources, 2 actions, 1 slots.");

  // The form points at the input that's wrong, and the later steps wait for a valid contract.
  const firstField = page.locator(".cf-card").first().getByLabel("Field", { exact: true }).first();
  await firstField.fill("Bad Name");
  await expect(firstField).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("Lowercase letters, digits and _", { exact: false }).first()).toBeVisible();
  await expect(status).toContainText("1 thing to fix.");
  await expect(next(page, "See what stays")).toBeDisabled();
  await expect(steps(page).getByRole("button", { name: /Ask for a view/ })).toBeDisabled();
  await firstField.fill("name");
  await expect(status).toContainText("A valid contract.");

  // Dropdowns change the contract and the generated file.
  const orders = page.locator(".cf-card").filter({ has: page.locator('input[value="orders"]') });
  await orders.getByRole("button", { name: "Add a field" }).click();
  const added = orders.locator(".cf-row").last();
  await added.getByLabel("Field", { exact: true }).fill("status");
  await added.getByLabel("Type").selectOption({ label: "One of a list" });
  await added.getByLabel("Options").fill("open, shipped, late");
  await expect(page.locator(".wt-code")).toContainText('status: z.enum(["open", "shipped", "late"])');

  // Step 2: the rows stay in the page; shared columns are marked.
  await next(page, "See what stays").click();
  await expect(page).toHaveURL(/step=data$/);
  await expect(page.getByRole("region", { name: "accounts records" }).getByText("model may see")).toBeVisible();
  await page.getByRole("button", { name: /^orders · 80$/ }).click();
  await expect(page.getByRole("region", { name: "orders records" }).getByRole("columnheader", { name: "status" })).toBeVisible();

  // Step 3: a preset runs through the real validator and draws.
  await next(page, "Ask for a view").click();
  await expect(page.locator(".wt-check")).toHaveText(/validator accepts this spec/);
  await page.getByRole("button", { name: "Top three products by units" }).click();
  await expect(page.locator(".wt-view").getByRole("table")).toBeVisible();
  await expect(page.getByRole("region", { name: "What crosses the contract" })).toContainText('"hash"');

  // Step 4: sign after confirming what's risky; it survives a reload.
  await next(page, "Review and sign").click();
  const sign = page.getByRole("button", { name: "Sign the review" });
  await page.getByLabel("Your name or email").fill("Playground Tester");
  await expect(sign).toBeDisabled();
  await page.getByRole("region", { name: "shared with model" }).getByLabel("Confirmed").check();
  await sign.click();
  await expect(page.getByText("Signed by Playground Tester for contract 1.0.0.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Take it to your app" })).toBeVisible();

  await page.reload();
  await expect(page.getByText("Signed by Playground Tester for contract 1.0.0.")).toBeVisible();

  // Changing the contract voids the signature.
  await steps(page)
    .getByRole("button", { name: /Describe your data/ })
    .click();
  await page.getByLabel("Contract version").fill("1.1.0");
  await steps(page)
    .getByRole("button", { name: /Review and sign/ })
    .click();
  await expect(page.getByRole("button", { name: "Sign the review" })).toBeVisible();
});

test("a blank contract still walks through to a view", async ({ page }) => {
  await page.goto("/playground");
  await page.getByRole("button", { name: "a blank contract" }).click();
  await expect(page.locator(".wt-status")).toContainText("A valid contract.");
  await steps(page)
    .getByRole("button", { name: /Ask for a view/ })
    .click();
  await expect(page.locator(".wt-check")).toHaveText(/validator accepts this spec/);
});

for (const width of [320, 375, 768]) {
  test(`every step fits at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    for (const step of ["contract", "data", "ask", "review"]) {
      await page.goto(`/playground?step=${step}`);
      await expect(page.locator(".wt-head h2")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), step).toBeLessThanOrEqual(0);
    }
  });
}
