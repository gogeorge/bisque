import { expect, type Page, test } from "@playwright/test";

const PASSWORD = "correct horse battery";

async function mailTo(page: Page, to: string, subject: RegExp) {
  let link = "";
  await expect(async () => {
    const all = (await (await page.request.get("/__dev/mail")).json()) as { to: string; subject: string; text: string }[];
    link = /http:\S+/.exec(all.filter((m) => m.to === to && subject.test(m.subject)).at(-1)?.text ?? "")?.[0] ?? "";
    expect(link).not.toBe("");
  }).toPass();
  return link;
}

async function signUp(page: Page, name: string, email: string) {
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Company or project").fill(`${name} Ltd`);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
}

test("an account, an app with real keys, a signed push, a teammate and a paid plan", async ({ page, browser }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const id = Date.now().toString(36);
  const ana = `ana-${id}@example.com`;
  await page.goto("/signup");
  await expect(page.getByText("simulated")).toHaveCount(0);
  await signUp(page, "Ana", ana);
  await expect(page.getByRole("heading", { name: "Welcome, Ana" })).toBeVisible();
  await expect(page.getByText("Confirm your email address to switch on")).toBeVisible();
  await page.goto(await mailTo(page, ana, /Confirm/));
  await page.getByRole("button", { name: "Confirm my address" }).click();
  await page.getByRole("link", { name: "Go to the dashboard" }).click();
  await expect(page.getByText("Confirm your email address to switch on")).toHaveCount(0);

  await page.goto("/dashboard/new");
  await page.getByLabel("App name").fill(`Ledger ${id}`);
  await page.getByRole("button", { name: "Create app" }).click();
  await expect(page.getByRole("heading", { name: `Ledger ${id}` })).toBeVisible();
  // The secret key is fetched only when it is asked for.
  await expect(page.getByText(/sk_live_•+/)).toBeVisible();
  await page.getByRole("button", { name: "Reveal" }).click();
  await expect(page.getByText(/^sk_live_[\w-]{43}$/)).toBeVisible();

  await page.getByRole("navigation", { name: "App sections" }).getByRole("link", { name: "Contract" }).click();
  await page.getByRole("button", { name: "Use the sample" }).click();
  await expect(page.getByLabel("Confirmed").first()).toBeVisible();
  for (const box of await page.getByLabel("Confirmed").all()) await box.check();
  await page.getByRole("button", { name: "Sign as Ana" }).click();
  await page.getByRole("button", { name: /^Push / }).click();
  await expect(page.getByText(/is live, pushed by Ana/)).toBeVisible();

  await page.goto("/dashboard/team");
  await page.getByLabel("Email", { exact: true }).fill(`bob-${id}@example.com`);
  await page.getByLabel("Role", { exact: true }).selectOption("viewer");
  await page.getByRole("button", { name: "Send invitation" }).click();
  await expect(page.getByText(`Invited bob-${id}@example.com.`)).toBeVisible();

  const other = await (await browser.newContext()).newPage();
  await other.goto(await mailTo(page, `bob-${id}@example.com`, /Join Ana Ltd/));
  await other.getByRole("link", { name: "Create an account" }).click();
  await signUp(other, "Bob", `bob-${id}@example.com`);
  await other.getByRole("button", { name: "Join as Bob" }).click();
  await other.getByRole("link", { name: new RegExp(`Ledger ${id}`) }).click();
  await expect(other.getByRole("heading", { name: "Keys" })).toBeVisible();
  // A viewer sees the app, and not its secret.
  await expect(other.getByText("BISQUE_SECRET_KEY", { exact: true })).toHaveCount(0);
  await other.goto(`/dashboard/apps/ledger-${id}/settings`);
  await other.getByRole("button", { name: "Rotate keys" }).click();
  await other.getByRole("button", { name: "Rotate keys" }).click();
  await expect(other.getByRole("alert")).toContainText("Your role on this team doesn't allow that");

  await page.goto("/dashboard/billing");
  await expect(page.getByText("$49 a month")).toBeVisible();
  await page.getByRole("button", { name: "Choose Team" }).click();
  await page.waitForURL(/billing\?paid=1/);
  await expect(page.locator("[data-current]").getByRole("heading", { name: "Team" })).toBeVisible();
  await page.getByRole("button", { name: "Manage billing" }).click();
  await expect(page.getByText("The fake Stripe portal")).toBeVisible();
  expect(errors).toEqual([]);
});

test("a forgotten password", async ({ page }) => {
  const email = `cy-${Date.now()}@example.com`;
  await page.goto("/signup");
  await signUp(page, "Cy", email);
  await page.getByRole("button", { name: "Log out" }).click();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("not my password");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByText("don't match an account")).toBeVisible();
  await page.getByRole("link", { name: "Forgot your password?" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send me a link" }).click();
  await expect(page.getByRole("status")).toContainText("on its way");
  await page.goto(await mailTo(page, email, /new password/));
  await page.getByLabel("New password").fill(`${PASSWORD} 2`);
  await page.getByRole("button", { name: "Save and log in" }).click();
  await expect(page.getByRole("heading", { name: "Welcome, Cy" })).toBeVisible();
});
