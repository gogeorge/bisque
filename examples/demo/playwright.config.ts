import { defineConfig, devices } from "@playwright/test";

const PORT = 5199;

/**
 * Real-browser tests of the demo and playground, against the real conductor
 * over HTTP. The scripted stand-in answers: the empty key below keeps them
 * from calling the model, whatever the surrounding shell has set.
 */
export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.e2e.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: { baseURL: `http://localhost:${PORT}`, trace: "on-first-retry", ...devices["Desktop Chrome"] },
  webServer: {
    command: "npx tsx scripts/dev.ts",
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    env: { PORT: String(PORT), CONDUCTOR_PORT: "8799", ANTHROPIC_API_KEY: "", DEMO_NO_LIMITS: "1" },
  },
});
