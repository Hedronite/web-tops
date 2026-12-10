import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { REAL_TOOL_TIMEOUT } from "../../gate/test-support-timeouts.ts";
import { arrayOf, isRecord, parseJson } from "../hygiene/tooling.ts";
import { SOURCE, realProject, type Project } from "./testkit.ts";

/**
 * One run and a join of its shards give gates 2, 3 and 4 the same verdicts. The runner and the coverage and CRAP
 * layers are the real ones; only the way gate 2 runs differs. They run in a child process, so that driving them
 * brings none of them into this file's coverage.
 */

const SRC = resolve(import.meta.dirname, "../..");

const from = (path: string): string => JSON.stringify(pathToFileURL(join(SRC, path)).href);

/**
 * The child: two shards of the project, then the real runner for one run and for the join of those shards, with and
 * without `--keep-going`. Its arguments are the project's directory and what to do to the shards' downloads first.
 * It is script text and not a source file, which coverage and mutation would hold as part of the product.
 */
const CHILD = `
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { realExec } from ${from("gate/exec.ts")};
import { runGate } from ${from("gate/runner.ts")};
import { cfg } from ${from("gate/testkit.ts")};
import { coverageLayer } from ${from("layers/coverage/index.ts")};
import { crapLayer } from ${from("layers/crap/index.ts")};
import { kitOf, testsLayer } from ${from("layers/tests/index.ts")};
import { runJoin, runShard } from ${from("layers/tests/modes.ts")};

const [, , cwd, plant] = process.argv;
const DOWNLOADS = ".web-tops/shard-tests";
const outDir = join(cwd, ".web-tops", "out");
const context = () => ({
  cwd,
  config: cfg({ tests: { shuffle: true }, coverage: { linesFloor: 85, exclude: [] } }),
  base: "origin/main",
  enforce: "hard",
  env: { PATH: process.env.PATH },
  exec: realExec,
  outDir,
  artifacts: new Map(),
});
for (const index of [1, 2]) {
  const at = context();
  await runShard(at, kitOf(at), { index, count: 2 });
  cpSync(join(outDir, "tests", "shard"), join(cwd, DOWNLOADS, "s" + index), { recursive: true });
}
const blob = (index) => join(cwd, DOWNLOADS, "s" + index, "blob-" + index + ".json");
// One shard's results are another's.
if (plant === "swapped") cpSync(blob(1), blob(2));
// A share whose results carry no coverage.
if (plant === "stripped") {
  const table = JSON.parse(readFileSync(blob(2), "utf8"));
  table[Number(table[0][3])] = {};
  writeFileSync(blob(2), JSON.stringify(table));
}
// Every share says its run reported coverage, with and without owning up to what failed.
if (plant === "forged" || plant === "emptied") {
  for (const index of [1, 2]) {
    const path = join(cwd, DOWNLOADS, "s" + index, "tests-partial.json");
    const partial = { ...JSON.parse(readFileSync(path, "utf8")), coverage: true };
    if (plant === "emptied") partial.findings = [];
    writeFileSync(path, JSON.stringify(partial));
  }
}
const joined = { ...testsLayer, run: (at) => runJoin(at, kitOf(at), DOWNLOADS) };
const verdicts = async (tests, keepGoing) => {
  rmSync(outDir, { recursive: true, force: true });
  const ran = await runGate({
    layers: [tests, coverageLayer, crapLayer],
    config: context().config,
    options: { maxTier: 1, keepGoing, json: false, dryRun: false, all: true },
    cwd,
    env: context().env,
    exec: realExec,
    outDir,
    now: () => Date.now(),
  });
  return ran.layers.map((one) => (one.id + " " + one.verdict + " " + (one.reason ?? "")).trim());
};
const rows = [];
for (const keepGoing of [false, true]) {
  rows.push({ one: await verdicts(testsLayer, keepGoing), joined: await verdicts(joined, keepGoing) });
}
process.stdout.write(JSON.stringify(rows));
`;

const projects: Project[] = [];

afterEach(() => {
  for (const item of projects.splice(0)) item.project.cleanup();
});

const spec = (body: string): string =>
  `import { describe, expect, it } from "vitest";\nimport { add } from "./a.ts";\n${body}\n`;

const GOOD = spec('it("adds", () => { expect(add(1, 2)).toBe(3); });');

/** A tracked project of two test files over one source file they cover whole. */
function fixture(second: string, config = ""): Project {
  const item = realProject({
    ".gitignore": "node_modules\n.web-tops\n",
    "src/a.ts": SOURCE,
    "src/one.test.ts": GOOD,
    "src/two.test.ts": spec(second),
    ...(config === "" ? {} : { "vitest.config.mjs": config }),
  });
  projects.push(item);
  const git = (...args: string[]): void => {
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: item.project.dir,
      timeout: REAL_TOOL_TIMEOUT,
    });
  };
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  return item;
}

interface Row {
  readonly one: readonly string[];
  readonly joined: readonly string[];
}

const strings = (value: unknown): string[] => arrayOf(value).map(String);

/** Without `--keep-going`, then with it. */
function matrix(item: Project, plant = "none"): Row[] {
  mkdirSync(join(item.project.dir, ".web-tops"), { recursive: true });
  const child = join(item.project.dir, ".web-tops", "parity-child.mjs");
  writeFileSync(child, CHILD);
  const run = spawnSync("bun", [child, item.project.dir, plant], {
    encoding: "utf8",
    timeout: REAL_TOOL_TIMEOUT,
  });
  expect(run.status, run.stderr).toBe(0);
  return arrayOf(parseJson(run.stdout))
    .filter(isRecord)
    .map((row) => ({ one: strings(row["one"]), joined: strings(row["joined"]) }));
}

const ON_FAILURE = "export default { test: { coverage: { reportOnFailure: true } } };\n";
const FAILING = 'it("fails", () => { expect(add(1, 1)).toBe(3); });';

const NOT_RUN = [
  "tests fail",
  "coverage not-run input lcov missing: tests fail",
  "crap not-run input coverage-json missing: tests fail",
];

const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;

// A child process kills no mutant, so Stryker has nothing to gain from these; the join's own tests hold the mutants.
describe.skipIf(insideStryker)("one run and a join of its shards agree on gates 2, 3 and 4", () => {
  // The last column is gate 3 in one run under --keep-going, so that no row agrees on nothing.
  it.each([
    ["all pass", 'it("a", () => { add(1, 1); });', "", "pass"],
    ["a failing test", FAILING, "", "not-run"],
    ["a skipped test", 'it("a", () => {});\nit.skip("b", () => {});', "", "pass"],
    ["a focused test", 'it.only("a", () => {});\nit("b", () => {});', "", "not-run"],
    ["a failing test with coverage.reportOnFailure", FAILING, ON_FAILURE, "pass"],
    ["a file that does not load", 'import "./nowhere.ts";', "", "not-run"],
    // The rule's edges: Vitest counts failed tests and suites, not the run's own failure.
    [
      "a file's hook that throws after every test passed",
      'import { afterAll } from "vitest";\nafterAll(() => { throw new Error("hook"); });\nit("a", () => {});',
      "",
      "not-run",
    ],
    [
      "a rejection nothing handles",
      'it("a", () => { void Promise.reject(new Error("later")); });',
      "",
      "pass",
    ],
  ])(
    "%s",
    (_label, second, config, gate3) => {
      const rows = matrix(fixture(second, config));
      expect(rows).toHaveLength(2);
      for (const row of rows) expect(row.joined).toEqual(row.one);
      expect(rows[1]?.one[1]).toMatch(new RegExp(`^coverage ${gate3}\\b`));
    },
    REAL_TOOL_TIMEOUT,
  );

  it.each([
    ["claim a report for tests that failed", "forged"],
    ["claim a report and own up to no failure", "emptied"],
  ])(
    "gives the same verdicts where the shares %s",
    (_label, plant) => {
      const rows = matrix(fixture(FAILING), plant);
      expect(rows).toHaveLength(2);
      for (const row of rows) expect(row.joined).toEqual(row.one);
      expect(rows[1]?.one[1]).toMatch(/^coverage not-run\b/);
    },
    REAL_TOOL_TIMEOUT,
  );

  it.each([
    ["a share's results are another's", "swapped"],
    ["a share's results carry no coverage", "stripped"],
  ])(
    "gives gates 3 and 4 nothing where %s",
    (_label, plant) => {
      const rows = matrix(fixture('it("a", () => {});'), plant);
      expect(rows[1]?.joined).toEqual(NOT_RUN);
    },
    REAL_TOOL_TIMEOUT,
  );
});
