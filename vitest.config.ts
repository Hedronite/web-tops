import { configDefaults, defineConfig } from "vitest/config";

/** How many test files run at once, when CI says; Vitest's own choice, one fewer than the CPUs, otherwise. */
const workers = Number(process.env["KIT_MAX_WORKERS"]);

export default defineConfig({
  test: {
    ...(workers > 0 ? { maxWorkers: workers } : {}),
    // Real git, bun and ESLint processes run in the gate, src/cli and src/diff tests; the macOS runner is slow.
    testTimeout: 30_000,
    include: ["src/**/*.test.ts", "packages/**/*.test.ts"],
    // Reserved: probes and the deliberate cheats are data, never collected as this kit's tests.
    exclude: [
      ...configDefaults.exclude,
      "probes/**",
      "fixtures/probe/**",
      "fixtures/complexity/**",
      // Reserved (M3): bad twins break rules on purpose; the example gates itself (G11).
      "fixtures/laws/**",
      "examples/node-service/**",
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "lcov"],
      reportsDirectory: "coverage",
      include: ["src/**/*.ts", "packages/**/*.ts"],
      exclude: [
        "src/**/*.test.ts",
        "src/**/test-support*.ts",
        "src/**/*.d.ts",
        "packages/**/*.test.ts",
        "packages/**/*.d.ts",
      ],
    },
  },
});
