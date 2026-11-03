import { defineProject } from "vitest/config";

// Unit tests only; the browser tests in e2e/ run under Playwright.
export default defineProject({
  test: { name: "demo", include: ["test/**/*.test.ts"] },
});
