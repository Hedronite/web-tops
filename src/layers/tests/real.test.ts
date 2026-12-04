import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { REAL_TOOL_TIMEOUT } from "../../gate/test-support-timeouts.ts";
import { isRecord, parseJson } from "../hygiene/tooling.ts";
import { SOURCE, realProject, type Project } from "./testkit.ts";

/**
 * What the fake Vitest of `modes.test.ts` assumes of the real one, each assumption pinned here (A1 to A12), so that a
 * Vitest that moves fails a test rather than leaving the fake behind. The shard and join runs are the real ones, in a
 * child process.
 */

const SRC = resolve(import.meta.dirname, "../..");

const from = (path: string): string => JSON.stringify(pathToFileURL(join(SRC, path)).href);

/** Script text, not a source file, which coverage and mutation would hold as part of the product. */
const CHILD = `
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { realExec } from ${from("gate/exec.ts")};
import { cfg } from ${from("gate/testkit.ts")};
import { kitOf } from ${from("layers/tests/index.ts")};
import { runJoin, runShard } from ${from("layers/tests/modes.ts")};

const [, , cwd, scenario] = process.argv;
const DOWNLOADS = ".web-tops/shard-tests";
const outDir = join(cwd, ".web-tops", "out");
const tests = join(outDir, "tests");
const name = (path) => relative(realpathSync(cwd), path);
const exits = [];
const recording = async (command, args, options) => {
  const result = await realExec(command, args, options);
  exits.push([args.some((arg) => arg.startsWith("--merge-reports")) ? "merge" : args[1], result.code]);
  return result;
};
const context = () => ({
  cwd,
  config: cfg({ tests: { shuffle: true }, coverage: { linesFloor: 85, exclude: [] } }),
  base: "origin/main",
  enforce: "hard",
  env: { PATH: process.env.PATH },
  exec: recording,
  outDir,
  artifacts: new Map(),
});
const text = (path) => (existsSync(path) ? readFileSync(path, "utf8") : null);
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const counts = (report) => ({
  total: report.numTotalTests,
  failed: report.numFailedTests,
  failedSuites: report.numFailedTestSuites,
  files: Object.fromEntries(
    report.testResults.map((file) => [
      name(file.name),
      {
        status: file.status,
        message: file.message,
        tests: file.assertionResults.map((one) => [one.fullName, one.status, Array.isArray(one.failureMessages), one.failureMessages.length > 0]),
      },
    ]),
  ),
});
/** What a shard's own run left: its results, whether it reported coverage, and its blob's flat table. */
const left = () => {
  const table = json(join(tests, "shard", "blob-1.json"));
  const root = table[0];
  const coverage = table[Number(root[3])];
  return {
    results: counts(json(join(tests, "vitest.json"))),
    reported: [existsSync(join(tests, "coverage", "lcov.info")), existsSync(join(tests, "coverage", "coverage-final.json"))],
    version: table[Number(root[0])],
    covered: Object.keys(coverage).map(name).sort(),
    recorded: text(join(tests, "report-on-failure")),
  };
};
const shard = async (index, count) => {
  const at = context();
  const result = await runShard(at, kitOf(at), { index, count });
  const folder = join(tests, "shard");
  if (existsSync(folder)) cpSync(folder, join(cwd, DOWNLOADS, "s" + index), { recursive: true });
  return result;
};
const join_ = async () => {
  const at = context();
  const result = await runJoin(at, kitOf(at), DOWNLOADS);
  const merged = join(tests, "vitest.json");
  return {
    verdict: result.verdict,
    rules: result.findings.map((one) => one.rule),
    handed: ["lcov", "coverage-json"].filter((key) => key in result.artifacts),
    written: [existsSync(join(tests, "coverage", "lcov.info")), existsSync(join(tests, "coverage", "coverage-final.json"))],
    results: existsSync(merged) ? counts(json(merged)) : null,
    lcov: text(join(tests, "coverage", "lcov.info")) ?? "",
    recorded: text(join(tests, "report-on-failure")),
  };
};
const out = { vitest: json(join(cwd, "node_modules", "vitest", "package.json")).version };
if (scenario === "replay") {
  const first = await shard(1, 1);
  const log = join(cwd, "order.log");
  out.ran = readFileSync(log, "utf8");
  rmSync(log);
  const replay = spawnSync(
    "node",
    ["node_modules/vitest/vitest.mjs", "run", "--config=.web-tops/out/tests/vitest.shard.config.mjs", "--sequence.shuffle", "--sequence.seed", String(first.seed)],
    { cwd, encoding: "utf8", env: { PATH: process.env.PATH } },
  );
  out.status = replay.status;
  out.replayed = readFileSync(log, "utf8");
} else if (scenario === "none") {
  out.shard = (await shard(1, 2)).findings.map((one) => one.rule);
  out.joined = (await join_()).rules;
} else if (scenario === "empty") {
  for (let index = 1; index <= 4; index += 1) await shard(index, 4);
  out.joined = await join_();
} else {
  await shard(1, 1);
  out.left = left();
  out.joined = await join_();
  if (scenario === "pass") {
    // A blob of another Vitest still carries its coverage, and the merge refuses it.
    const blob = join(cwd, DOWNLOADS, "s1", "blob-1.json");
    const table = json(blob);
    table[Number(table[0][0])] = "0.0.0";
    writeFileSync(blob, JSON.stringify(table));
    out.foreign = await join_();
  }
}
out.exits = exits;
process.stdout.write(JSON.stringify(out));
`;

const projects: Project[] = [];

afterEach(() => {
  for (const item of projects.splice(0)) item.project.cleanup();
});

const spec = (body: string): string =>
  `import { describe, expect, it } from "vitest";\nimport { add } from "./a.ts";\n${body}\n`;

const PASSING = spec('it("passes", () => { expect(add(1, 2)).toBe(3); });');
const FAILING = spec('it("fails", () => { expect(add(1, 1)).toBe(3); });');

const FILES = {
  "src/a.ts": SOURCE,
  "src/unimported.ts": "export const idle = (n: number): number => n + 1;\n",
  "src/one.test.ts": PASSING,
};

function child(files: Record<string, string>, scenario: string): Record<string, unknown> {
  const item = realProject(files);
  projects.push(item);
  mkdirSync(join(item.project.dir, ".web-tops"), { recursive: true });
  const path = join(item.project.dir, ".web-tops", "real-child.mjs");
  writeFileSync(path, CHILD);
  const run = spawnSync("bun", [path, item.project.dir, scenario], {
    encoding: "utf8",
    timeout: REAL_TOOL_TIMEOUT,
  });
  expect(run.status, run.stderr).toBe(0);
  const out = parseJson(run.stdout);
  return isRecord(out) ? out : {};
}

const ON_FAILURE = "export default { test: { coverage: { reportOnFailure: true } } };\n";

const test = (name: string, status: string, failed = false): unknown[] => [
  name,
  status,
  true,
  failed,
];

const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;

// A child process kills no mutant, so Stryker has nothing to gain from these.
describe.skipIf(insideStryker)("what the fake Vitest assumes of the real one", () => {
  it(
    "on a run that passes: the list, the report, the blob and the merge",
    () => {
      const out = child(FILES, "pass");
      // A1: `list --filesOnly --json` and a passing run and merge exit 0.
      expect(out["exits"]).toEqual([
        ["list", 0],
        ["run", 0],
        ["list", 0],
        ["merge", 0],
        ["list", 0],
        ["merge", 1],
      ]);
      // A2: the JSON counts tests and failures, and names each file by its path with each test's status.
      expect(out["left"]).toMatchObject({
        results: {
          total: 1,
          failed: 0,
          failedSuites: 0,
          files: {
            "src/one.test.ts": { status: "passed", message: "", tests: [test("passes", "passed")] },
          },
        },
        // A3: a passing run reports coverage.
        reported: [true, true],
        // A4: the blob is a flat table whose root's first entry names the version and fourth the coverage, by file.
        version: out["vitest"],
        covered: ["src/a.ts", "src/unimported.ts"],
        // A5: loading the gate's config records that coverage.reportOnFailure is not set.
        recorded: "false",
      });
      // A6: the merge of the blobs counts the same, and counts a source no test imports at no hits.
      expect(out["joined"]).toMatchObject({
        verdict: "pass",
        rules: [],
        handed: ["lcov", "coverage-json"],
        written: [true, true],
        results: { total: 1, failed: 0, failedSuites: 0 },
      });
      const lcov = isRecord(out["joined"]) ? String(out["joined"]["lcov"]) : "";
      const record = lcov
        .split("end_of_record")
        .find((one) => one.includes("SF:src/unimported.ts\n"));
      expect(record).toContain("LH:0");
      // A7: the merge refuses a blob of another Vitest.
      expect(out["foreign"]).toMatchObject({
        verdict: "fail",
        rules: ["vitest-failed"],
        handed: [],
      });
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "on a run with a failing, a skipped, a todo and a focused test and a file that does not load",
    () => {
      const out = child(
        {
          "src/a.ts": SOURCE,
          "src/fail.test.ts": FAILING,
          "src/skip.test.ts": spec('it("runs", () => {});\nit.skip("skipped", () => {});'),
          "src/todo.test.ts": spec('it("runs", () => {});\nit.todo("todo");'),
          "src/focus.test.ts": spec('it.only("focused", () => {});\nit("other", () => {});'),
          "src/load.test.ts": 'import "./nowhere.ts";\n',
        },
        "mixed",
      );
      // A8: skipped and todo tests are counted in the total and are no failure; a focused test under
      // `--allowOnly=false` fails; a file that does not load is a failed suite with a message and no test.
      const results = {
        total: 7,
        failed: 2,
        failedSuites: 3,
        files: {
          "src/fail.test.ts": { status: "failed", tests: [test("fails", "failed", true)] },
          "src/skip.test.ts": {
            status: "passed",
            tests: [test("runs", "passed"), test("skipped", "skipped")],
          },
          "src/todo.test.ts": {
            status: "passed",
            tests: [test("runs", "passed"), test("todo", "todo")],
          },
          "src/focus.test.ts": { status: "failed" },
          "src/load.test.ts": { status: "failed", tests: [] },
        },
      };
      // A9: a run with failures exits 1 and reports no coverage; its blob carries the coverage all the same.
      expect(out["exits"]).toEqual([
        ["list", 0],
        ["run", 1],
        ["list", 0],
        ["merge", 1],
      ]);
      expect(out["left"]).toMatchObject({
        results,
        reported: [false, false],
        covered: ["src/a.ts"],
      });
      // The file that does not load says why.
      expect(JSON.stringify(out["left"])).toMatch(
        /"src\/load\.test\.ts":\{"status":"failed","message":"[^"]*nowhere/,
      );
      // A10: the merge counts the same, and writes a coverage report whatever the tests did.
      expect(out["joined"]).toMatchObject({
        verdict: "fail",
        results,
        written: [true, true],
        handed: [],
      });
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "on a failing run where coverage.reportOnFailure is set",
    () => {
      const out = child(
        { ...FILES, "vitest.config.mjs": ON_FAILURE, "src/two.test.ts": FAILING },
        "mixed",
      );
      // A11: with it set a failing run reports coverage, and loading the gate's config records it.
      expect(out["left"]).toMatchObject({ reported: [true, true], recorded: "true" });
      expect(out["joined"]).toMatchObject({ handed: ["lcov", "coverage-json"], recorded: "true" });
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "where there is no test file, and where a shard is given none",
    () => {
      // A12: `list` exits 0 with nothing where there is no test file.
      expect(child({ "src/a.ts": SOURCE }, "none")).toMatchObject({
        shard: ["zero-tests"],
        joined: ["zero-tests"],
        exits: [
          ["list", 0],
          ["list", 0],
        ],
      });
      expect(
        child({ "src/a.ts": SOURCE, "src/one.test.ts": PASSING }, "empty")["joined"],
      ).toMatchObject({
        verdict: "pass",
        rules: [],
        results: { total: 1 },
      });
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "replays a shard: the same files and seed run in the same order again",
    () => {
      const names = ["a1", "b2", "c3", "d4", "e5", "f6"];
      const logged = (name: string): string =>
        `import { appendFileSync } from "node:fs";\nimport { it } from "vitest";\nit("${name}", () => { appendFileSync("order.log", "${name} "); });\n`;
      const out = child(
        {
          "src/a.ts": SOURCE,
          // One worker, so that the order the files start in is the order they run in.
          "vitest.config.mjs": "export default { test: { maxWorkers: 1 } };\n",
          ...Object.fromEntries(names.map((name) => [`src/${name}.test.ts`, logged(name)])),
        },
        "replay",
      );
      expect(out["status"]).toBe(0);
      expect(String(out["ran"]).trim().split(" ").sort()).toEqual(names);
      expect(out["replayed"]).toBe(out["ran"]);
    },
    REAL_TOOL_TIMEOUT,
  );
});
