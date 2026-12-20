import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { REAL_TOOL_TIMEOUT } from "../gate/test-support-timeouts.ts";
import { realProject } from "../layers/tests/testkit.ts";
import { commit, git, write } from "./test-support.ts";

// Both scopes are taken in child processes, so that these runs are not part of what the mutation layer re-runs for
// every mutant of the diff step.
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const KIT = join(import.meta.dirname, "../..");

const SCRIPT = `
const [kit, cwd] = process.argv.slice(2);
const { diffScope } = await import(kit + "/src/diff/scope.ts");
const result = await diffScope({ cwd, base: "main" });
console.log(JSON.stringify(result));
`;

const STATE_SCRIPT = `
const [kit, cwd, home] = process.argv.slice(2);
const { join } = await import("node:path");
const { pathToFileURL } = await import("node:url");
const { chromiumState } = await import(pathToFileURL(kit + "/src/lock/environment.ts").href);
const state = chromiumState(join(cwd, "playwright-fixture"), process.env, "linux", home);
console.log(JSON.stringify({ state }));
`;

const BASE = [
  "export function add(a: number, b: number): number {",
  "  return a + b;",
  "}",
  "",
].join("\n");

const CHANGED = [
  "export function add(a: number, b: number): number {",
  "  return a + b + 0;",
  "}",
  "",
].join("\n");

const BROWSER_ONLY = "export function browserOnly(): number {\n  return 7;\n}\n";

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function probeTest(home: string): string {
  const environmentUrl = pathToFileURL(join(KIT, "src/lock/environment.ts")).href;
  return [
    'import { join } from "node:path";',
    'import { describe, expect, it } from "vitest";',
    `import { chromiumState } from ${JSON.stringify(environmentUrl)};`,
    'import { add } from "./m.ts";',
    'const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;',
    'const scopeCoverage = process.env["WEBTOPS_SCOPE_COVERAGE"] !== undefined;',
    `const home = ${JSON.stringify(home)};`,
    'const playwright = () => join(process.cwd(), "playwright-fixture");',
    'it("covers the changed function", () => {',
    "  expect(add(1, 2)).toBe(3);",
    "});",
    'it("reads the same default chromium cacheDir through the original environment reader", () => {',
    '  expect(chromiumState(playwright(), process.env, "linux", home)).toBe("present");',
    "});",
    'describe.skipIf(insideStryker || scopeCoverage)("browser probe", () => {',
    '  it("calls the unchanged browser-only function when a browser path is set or chromium is present", async () => {',
    '    const set = process.env["PLAYWRIGHT_BROWSERS_PATH"] !== undefined;',
    '    const present = chromiumState(playwright(), process.env, "linux", home) === "present";',
    "    if (set || present) {",
    '      const { browserOnly } = await import("./browser-only.ts");',
    "      expect(browserOnly()).toBe(7);",
    "    }",
    "  });",
    "});",
    "",
  ].join("\n");
}

function branchWithProbe(home: string): string {
  const { project } = realProject({
    ".gitignore": "node_modules\n.web-tops\n",
    "src/m.ts": BASE,
    "src/browser-only.ts": BROWSER_ONLY,
  });
  dirs.push(project.dir);
  git(project.dir, "init", "-q", "-b", "main");
  commit(project.dir, "base");
  git(project.dir, "switch", "-q", "-c", "work");
  write(project.dir, {
    "src/m.ts": CHANGED,
    "src/probe.test.ts": probeTest(home),
    "playwright-fixture/node_modules/@playwright/test/package.json": JSON.stringify({
      version: "1.65.1",
    }),
    "playwright-fixture/node_modules/playwright-core/package.json": JSON.stringify({
      name: "playwright-core",
      version: "1.65.1",
    }),
    "playwright-fixture/node_modules/playwright-core/browsers.json": JSON.stringify({
      browsers: [{ name: "chromium", revision: "1234" }],
    }),
  });
  commit(project.dir, "work");
  return project.dir;
}

interface ScopeResult {
  readonly outcome: string;
  readonly mutate: readonly string[];
  readonly keys: readonly string[];
}

const field = (value: unknown, key: string): unknown => Reflect.get(Object(value), key);
const stringsOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.map((item) => String(item)) : [];

function envWith(browserPath: string | undefined): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  delete env["PLAYWRIGHT_BROWSERS_PATH"];
  if (browserPath !== undefined) env["PLAYWRIGHT_BROWSERS_PATH"] = browserPath;
  return env;
}

function scopeWith(cwd: string, browserPath: string | undefined): ScopeResult {
  const dir = tempDir("wt-scope-env-");
  const script = join(dir, "scope.mjs");
  writeFileSync(script, SCRIPT);
  const run = spawnSync("bun", [script, KIT, cwd], {
    cwd,
    env: envWith(browserPath),
    encoding: "utf8",
  });
  expect(run.status, run.stderr).toBe(0);
  const parsed: unknown = JSON.parse(run.stdout);
  const scope = field(parsed, "scope");
  const covered = field(scope, "coveredFunctions");
  const keys = (Array.isArray(covered) ? covered : []).map((ref) => String(field(ref, "key")));
  return {
    outcome: String(field(parsed, "outcome")),
    mutate: stringsOf(field(scope, "mutate")),
    keys,
  };
}

function chromiumStateWith(cwd: string, home: string, browserPath: string | undefined): string {
  const dir = tempDir("wt-state-env-");
  const script = join(dir, "state.mjs");
  writeFileSync(script, STATE_SCRIPT);
  const run = spawnSync("bun", [script, KIT, cwd, home], {
    cwd,
    env: envWith(browserPath),
    encoding: "utf8",
  });
  expect(run.status, run.stderr).toBe(0);
  return String(field(JSON.parse(run.stdout), "state"));
}

const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;

function expectStableScope(results: readonly ScopeResult[]): void {
  const first = results[0];
  if (first === undefined) throw new Error("no scope result to compare");
  expect(first.outcome).toBe("scope");
  expect(first.keys).toContain("src/m.ts::add");
  expect(first.mutate.some((entry) => entry.startsWith("src/m.ts:"))).toBe(true);
  for (const result of results) {
    expect(result.outcome).toBe("scope");
    expect(result.mutate).toEqual(first.mutate);
    expect(result.keys).toEqual(first.keys);
    expect(result.keys).not.toContain("src/browser-only.ts::browserOnly");
    expect(result.mutate.some((entry) => entry.startsWith("src/browser-only.ts"))).toBe(false);
  }
}

function expectChromiumStates(cwd: string, home: string, missing: string, populated: string): void {
  expect(chromiumStateWith(cwd, home, undefined)).toBe("present");
  expect(chromiumStateWith(cwd, home, missing)).toBe("missing");
  expect(chromiumStateWith(cwd, home, populated)).toBe("present");
}

describe.skipIf(insideStryker)("diffScope with the scope-coverage environment", () => {
  it(
    "keeps the same mutate entries across unset, missing, and populated PLAYWRIGHT_BROWSERS_PATH, including when the probe reads the original chromium cacheDir",
    () => {
      const home = tempDir("wt-scope-home-");
      write(home, { ".cache/ms-playwright/chromium-1234/INSTALLATION_COMPLETE": "" });
      const cwd = branchWithProbe(home);
      const parent = tempDir("wt-scope-browsers-");
      const missing = join(parent, "missing");
      const populated = join(parent, "populated");
      write(populated, { "chromium-1234/INSTALLATION_COMPLETE": "" });
      expectChromiumStates(cwd, home, missing, populated);
      const results = [undefined, missing, populated].map((browserPath) =>
        scopeWith(cwd, browserPath),
      );
      expectStableScope(results);
    },
    REAL_TOOL_TIMEOUT * 6,
  );
});
