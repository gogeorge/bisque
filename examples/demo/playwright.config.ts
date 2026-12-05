import { defineConfig, devices } from "@playwright/test";

const PORT = 5199;
const HOSTED_PORT = 5198;

/**
 * Real-browser tests of the demo and playground, twice:
 * - "local": against the real conductor over HTTP (`scripts/dev.ts`). The
 *   scripted stand-in answers: the empty key below keeps them from calling
 *   the model, whatever the surrounding shell has set.
 * - "hosted": against the static build the website serves at /demo/, where
 *   the conductor and token route run inside the page (src/inpage.ts).
 */
export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.e2e.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: { trace: "on-first-retry", ...devices["Desktop Chrome"] },
  projects: [
    { name: "local", use: { baseURL: `http://localhost:${PORT}/` } },
    { name: "hosted", use: { baseURL: `http://localhost:${HOSTED_PORT}/demo/` } },
  ],
  webServer: [
    {
      command: "npx tsx scripts/dev.ts",
      url: `http://localhost:${PORT}`,
      reuseExistingServer: false,
      env: { PORT: String(PORT), CONDUCTOR_PORT: "8799", ANTHROPIC_API_KEY: "", DEMO_NO_LIMITS: "1" },
    },
    {
      // Builds into apps/site/dist/demo, as the website's build does, then serves it under /demo/.
      command: `npx vite build --configLoader runner --mode hosted --logLevel warn && npx vite preview --configLoader runner --mode hosted --port ${HOSTED_PORT} --strictPort`,
      url: `http://localhost:${HOSTED_PORT}/demo/`,
      reuseExistingServer: false,
    },
  ],
});
