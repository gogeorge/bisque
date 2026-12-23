import { defineConfig, devices } from "@playwright/test";

/** The dashboard against the real service, with a fake Stripe and mail kept in memory. Needs `pnpm build` first. */
export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.e2e.ts",
  retries: process.env.CI ? 1 : 0,
  reporter: "list",
  use: { baseURL: "http://localhost:8789", trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: { command: "PORT=8789 npx tsx dev.ts", url: "http://localhost:8789/health", reuseExistingServer: false, timeout: 60_000 },
});
