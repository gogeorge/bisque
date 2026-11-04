import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: ["packages/*", "eval", "examples/4caster-fixture", "examples/demo", "apps/site"],
  },
});
