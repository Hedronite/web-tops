import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Real git, bun and ESLint processes run in the gate, src/cli and src/diff tests; the macOS runner is slow.
    testTimeout: 30_000,
    // Not the default, `node_modules/.vitest-cache`: Vitest clears that folder when the lockfile hash differs from
    // the one stored in it, and a test's temporary project that links `node_modules` and has no lockfile of its own
    // would clear it while this run reads it. This run keeps a folder no such project uses.
    fsModuleCachePath: "node_modules/.vitest-cache-kit",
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
      "poire/**",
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
