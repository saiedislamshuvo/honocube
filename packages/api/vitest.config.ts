import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["tests/**/*.test.ts"],
    coverage: {
      provider: "v8",
      // All of src, no exclusions: type-only and re-export shim files
      // contribute no executable lines, so they need no carve-out and
      // the floor cannot be gamed by moving code into an excluded
      // folder. Risk-target suites live in tests/risk-targets/.
      include: ["src/**/*.ts"],
      reporter: ["text", "json-summary"],
      reportsDirectory: "./coverage",
      // Floor, not aspiration: set just below the measured level
      // (2026-12-19: lines 92.77, statements 90.83, functions 93.27,
      // branches 84.45) so a change that drops coverage fails, while
      // ordinary refactors have a small margin. Raise these as
      // coverage rises; never lower them to make a change pass.
      // The 99/95 aspiration is not met yet — branches are the gap.
      thresholds: {
        lines: 92,
        statements: 90,
        functions: 92,
        branches: 83,
      },
    },
  },
});
