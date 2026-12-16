import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const posix = (path: string): string => path.split(sep).join("/");

function sentinelTest(): string {
  return [
    'import { expect, it } from "vitest";',
    'it("sentinel", () => { expect(1).toBe(1); });',
    "",
  ].join("\n");
}

function sentinelSetup(): string {
  return [
    "globalThis.__stryker__ ??= {};",
    "globalThis.__stryker__.mutantCoverage ??= { static: {}, perTest: {} };",
    "",
  ].join("\n");
}

function sentinelConfig(test: string, setup: string, cache: string): string {
  return [
    "export default {",
    "  test: {",
    `    include: [${JSON.stringify(test)}],`,
    `    setupFiles: [${JSON.stringify(setup)}],`,
    '    environment: "node",',
    '    forceRerunTriggers: ["**/*"],',
    `    fsModuleCachePath: ${JSON.stringify(cache)},`,
    "  },",
    "};",
    "",
  ].join("\n");
}

/**
 * Writes the one-test sentinel that Stryker's Vitest runner runs when a dry run found mutants but no related test:
 * a trivial passing test that imports no project source, a setup file with empty mutant coverage so the planner
 * reports those mutants as NoCoverage, and a Vitest config that includes only that test and keeps its own cache.
 * Returns the sentinel config's path relative to the project root.
 */
export function writeSentinel(cwd: string, outDir: string): string {
  const directory = join(outDir, "mutation", "sentinel");
  mkdirSync(directory, { recursive: true });
  // Not named *.test.*: a project without an exclude of `.web-tops` must not collect the sentinel as its own test.
  const test = join(directory, "sentinel.mjs");
  const setup = join(directory, "sentinel-setup.mjs");
  const config = join(directory, "vitest.sentinel.config.mjs");
  writeFileSync(test, sentinelTest());
  writeFileSync(setup, sentinelSetup());
  writeFileSync(
    config,
    sentinelConfig(
      posix(relative(cwd, test)),
      posix(relative(cwd, setup)),
      join(directory, "module-cache"),
    ),
  );
  return posix(relative(cwd, config));
}
