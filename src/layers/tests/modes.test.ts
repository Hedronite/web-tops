import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { REAL_TOOL_TIMEOUT } from "../../gate/test-support-timeouts.ts";
import type { Exec, LayerResult } from "../../gate/types.ts";
import { arrayOf, isRecord, parseJson, str } from "../hygiene/tooling.ts";
import { kitOf, writeKitConfig } from "./index.ts";
import { runJoin, runShard } from "./modes.ts";
import { parsePartial, type TestsPartial } from "./partial.ts";
import { vitestNodeUrl, writeShardConfig } from "./shard-config.ts";
import { contextFor, realProject, rulesOf, type Project } from "./testkit.ts";

/**
 * The shard and join runs over a fake Vitest, which writes the files the layer reads, so that a mutant is judged
 * without starting one. Each thing the fake assumes of the real Vitest is pinned in `real.test.ts` (A1 to A12), and
 * `parity.test.ts` holds one run and a join to the same verdicts.
 */

const projects: Project[] = [];

afterEach(() => {
  for (const item of projects.splice(0)) item.project.cleanup();
});

/** How one test file of the fake project ends. */
type Outcome = "pass" | "fail" | "skip" | "unloadable" | "quiet-fail";

interface Fake {
  readonly files: Readonly<Record<string, Outcome>>;
  readonly reportOnFailure?: boolean;
  readonly mergeFails?: boolean;
}

const FILES: Fake = {
  files: { "src/one.test.ts": "pass", "src/two.test.ts": "pass", "src/three.test.ts": "pass" },
};

const withTwo = (outcome: Outcome): Fake => ({
  files: { ...FILES.files, "src/two.test.ts": outcome },
});

const TIMINGS = '{"seconds":{"src/one.test.ts":9,"src/two.test.ts":1}}';

function real(files: Record<string, string> = {}): Project {
  const item = realProject({ ".web-tops/test-timings.json": TIMINGS, ...files }, "isolated");
  projects.push(item);
  return item;
}

/** What Vitest's JSON says of a file with each outcome: the file's status, and its one test's, if it has one. */
const OUTCOMES: Readonly<Record<Outcome, readonly [string, string | undefined]>> = {
  pass: ["passed", "passed"],
  fail: ["failed", "failed"],
  skip: ["passed", "skipped"],
  unloadable: ["failed", undefined],
  "quiet-fail": ["passed", "failed"],
};

const testOf = (name: string, status: string): Record<string, unknown> => ({
  status,
  fullName: name,
  failureMessages: status === "failed" ? ["expected"] : [],
});

/** One file's entry in Vitest's JSON results. */
function resultOf(name: string, outcome: Outcome): Record<string, unknown> {
  const [status, test] = OUTCOMES[outcome];
  return {
    name,
    status,
    message: test === undefined ? "Cannot find module" : "",
    assertionResults: test === undefined ? [] : [testOf(name, test)],
  };
}

function reportOf(results: readonly Record<string, unknown>[]): Record<string, unknown> {
  const tests = results.flatMap((one) => arrayOf(one["assertionResults"]).filter(isRecord));
  return {
    numTotalTests: tests.length,
    numFailedTests: tests.filter((one) => one["status"] === "failed").length,
    numFailedTestSuites: results.filter((one) => one["status"] === "failed").length,
    testResults: results,
  };
}

const flag = (args: readonly string[], name: string): string | undefined =>
  args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);

/** The coverage files a run leaves in the directory the gate named. */
function leaveCoverage(args: readonly string[], cwd: string): void {
  const reports = join(cwd, flag(args, "--coverage.reportsDirectory") ?? "");
  mkdirSync(reports, { recursive: true });
  writeFileSync(join(reports, "lcov.info"), "SF:src/a.ts\nDA:1,1\nend_of_record\n");
  writeFileSync(join(reports, "coverage-final.json"), "{}");
}

/** What a run leaves: its JSON results, and an exit code that says whether a suite failed. */
function finishRun(
  args: readonly string[],
  results: readonly Record<string, unknown>[],
): ReturnType<Exec> {
  const report = reportOf(results);
  writeFileSync(flag(args, "--outputFile.json") ?? "", JSON.stringify(report));
  const code = report["numFailedTestSuites"] === 0 ? 0 : 1;
  return Promise.resolve({ code, stdout: "", stderr: "" });
}

const done = (code = 0, stderr = ""): ReturnType<Exec> =>
  Promise.resolve({ code, stdout: "", stderr });

function listRun(fake: Fake, cwd: string, list: string): ReturnType<Exec> {
  const files = Object.keys(fake.files).map((file) => ({ file: join(cwd, file) }));
  writeFileSync(list, JSON.stringify(files));
  return done();
}

function shardRun(
  fake: Fake,
  args: readonly string[],
  cwd: string,
  blob: string,
): ReturnType<Exec> {
  const given = arrayOf(parseJson(readFileSync(join(dirname(blob), "files.json"), "utf8")));
  const outcome = (file: string): Outcome => fake.files[file] ?? "pass";
  const results = given.map(String).map((file) => resultOf(join(cwd, file), outcome(file)));
  // Vitest's flat table: the root names the version, the results, the errors and the coverage by index.
  const table = [["1", "2", "3", "4"], "5.1.0", results, [], { "src/a.ts": 1 }];
  writeFileSync(blob, JSON.stringify(table));
  return finishRun(args, results);
}

function mergeRun(fake: Fake, args: readonly string[], cwd: string): ReturnType<Exec> {
  if (fake.mergeFails === true) return done(1, "cannot merge");
  const blobs = flag(args, "--merge-reports") ?? "";
  const results = readdirSync(blobs).flatMap((name) =>
    arrayOf(arrayOf(parseJson(readFileSync(join(blobs, name), "utf8")))[2]).filter(isRecord),
  );
  // A merge writes a coverage report whatever the tests did.
  leaveCoverage(args, cwd);
  return finishRun(args, results);
}

/** A run of the suite: a shard's into its blob, or the merge of the blobs. */
function suiteRun(fake: Fake, args: readonly string[], cwd: string): ReturnType<Exec> {
  const blob = args.includes("--reporter=blob") ? flag(args, "--outputFile.blob") : undefined;
  return blob === undefined ? mergeRun(fake, args, cwd) : shardRun(fake, args, cwd, blob);
}

const startsVitest = (command: string, args: readonly string[]): boolean =>
  command === "node" && String(args[0]).includes("vitest");

/** A Vitest that lists the fake's files, runs a shard's into a blob, and merges blobs. */
function vitest(fake: Fake): Exec {
  return (command, args, options) => {
    if (!startsVitest(command, args)) {
      return Promise.resolve({ code: null, stdout: "", stderr: "", failure: "tool-missing" });
    }
    const cwd = String(options?.cwd);
    // Loading the gate's config records what the project asks of coverage.
    const kept = join(cwd, ".web-tops", "out", "tests", "report-on-failure");
    writeFileSync(kept, String(fake.reportOnFailure === true));
    const list = flag(args, "--json");
    return list === undefined ? suiteRun(fake, args, cwd) : listRun(fake, cwd, list);
  };
}

const DOWNLOADS = ".web-tops/shard-tests";

/** One shard's run, its folder then kept where CI would download it. */
async function shard(
  item: Project,
  fake: Fake,
  index: number,
  count: number,
): Promise<LayerResult> {
  const context = contextFor(item, vitest(fake));
  const result = await runShard(context, kitOf(context), { index, count });
  const folder = join(item.outDir, "tests", "shard");
  if (existsSync(folder)) {
    cpSync(folder, join(item.project.dir, DOWNLOADS, `s${String(index)}`), { recursive: true });
  }
  return result;
}

/** The join's run; `null` is a join that is not given the shards' tests. */
function joined(
  item: Project,
  fake: Fake,
  testsJoinDir: string | null = DOWNLOADS,
): Promise<LayerResult> {
  const context = contextFor(item, vitest(fake));
  return runJoin(context, kitOf(context), testsJoinDir ?? undefined);
}

async function sharded(fake: Fake = FILES, count = 2): Promise<Project> {
  const item = real();
  for (let index = 1; index <= count; index += 1) await shard(item, fake, index, count);
  return item;
}

const partialPath = (item: Project, index: number): string =>
  join(item.project.dir, DOWNLOADS, `s${String(index)}`, "tests-partial.json");

function saved(item: Project, index: number): TestsPartial {
  const partial = parsePartial(readFileSync(partialPath(item, index), "utf8"));
  if (partial === undefined) throw new Error(`shard ${String(index)} left no readable partial`);
  return partial;
}

function tamper(item: Project, index: number, change: Partial<TestsPartial>): void {
  writeFileSync(partialPath(item, index), JSON.stringify({ ...saved(item, index), ...change }));
}

/** Where a run left the artifact of this name. */
const artifact = (result: LayerResult, name: string): string => String(result.artifacts[name]);

describe("the tests layer split across shards and joined", () => {
  it(
    "runs each file in one shard by its recorded time, and the join judges them as one run",
    async () => {
      const item = real();
      const first = await shard(item, FILES, 1, 2);
      const second = await shard(item, FILES, 2, 2);
      expect([first.verdict, second.verdict]).toEqual(["pass", "pass"]);
      const given = [saved(item, 1).assigned, saved(item, 2).assigned];
      expect(given[0]).toContain("src/one.test.ts");
      expect(given[1]).toContain("src/two.test.ts");
      expect(given.flat().sort()).toEqual([
        "src/one.test.ts",
        "src/three.test.ts",
        "src/two.test.ts",
      ]);
      expect(first.seed).toBe(saved(item, 1).seed);
      expect(first.findings.at(-1)).toMatchObject({
        rule: "tests-shard",
        verdict: "pass",
        message: `shard 1/2 ran ${String(given[0]?.length)} of 3 test files, seed ${String(first.seed)}; judged with the other shards at the join`,
      });

      const result = await joined(item, FILES);
      expect(rulesOf(result)).toEqual([]);
      expect(result.verdict).toBe("pass");
      const json = parseJson(readFileSync(artifact(result, "vitest-json"), "utf8"));
      expect(json).toMatchObject({ numTotalTests: 3 });
      expect(existsSync(artifact(result, "lcov"))).toBe(true);
      expect(existsSync(artifact(result, "coverage-json"))).toBe(true);
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "a failing test fails its shard and, once, the join",
    async () => {
      const fake = withTwo("fail");
      const item = real();
      const verdicts = [await shard(item, fake, 1, 2), await shard(item, fake, 2, 2)].map(
        (one) => one.verdict,
      );
      expect(verdicts).toEqual(["pass", "fail"]);
      const result = await joined(item, fake);
      expect(result.verdict).toBe("fail");
      expect(rulesOf(result)).toEqual(["test-failed"]);
      // The join judged the merged results rather than stopping at the shards' findings.
      expect(result.artifacts["vitest-json"]).toBe(join(item.outDir, "tests", "vitest.json"));
      // Gates 3 and 4 are handed no coverage from tests that failed.
      expect(Object.keys(result.artifacts).sort()).toEqual([
        "setup-files",
        "vitest-config",
        "vitest-json",
      ]);
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "refuses each way the partials can fall short",
    async () => {
      const item = await sharded();
      const kept = join(item.project.dir, "kept");
      cpSync(join(item.project.dir, DOWNLOADS), kept, { recursive: true });
      const restore = (): void => {
        rmSync(join(item.project.dir, DOWNLOADS), { recursive: true });
        cpSync(kept, join(item.project.dir, DOWNLOADS), { recursive: true });
      };
      const after = async (plant: () => void): Promise<string[]> => {
        restore();
        plant();
        const result = await joined(item, FILES);
        expect(result.verdict).toBe("fail");
        return rulesOf(result);
      };
      const folder = (index: number): string =>
        join(item.project.dir, DOWNLOADS, `s${String(index)}`);

      expect(
        await after(() => {
          rmSync(join(folder(2), "blob-2.json"));
        }),
      ).toEqual(["tests-join-blob"]);
      expect((await joined(item, FILES)).findings.map((one) => one.message)).toEqual([
        "shard 2 left no blob report",
      ]);
      expect(
        await after(() => {
          rmSync(folder(2), { recursive: true });
        }),
      ).toEqual(expect.arrayContaining(["tests-join-shards", "tests-join-files"]));
      expect(
        await after(() => {
          writeFileSync(partialPath(item, 1), "{");
        }),
      ).toEqual(expect.arrayContaining(["tests-join-partial", "tests-join-shards"]));
      // A shard that lies about the files there are: the join lists them itself.
      expect(
        await after(() => {
          tamper(item, 1, { all: "0" });
        }),
      ).toEqual(["tests-join-list"]);
      expect(
        await after(() => {
          tamper(item, 1, { assigned: [...saved(item, 1).assigned, ...saved(item, 2).assigned] });
        }),
      ).toEqual(expect.arrayContaining(["tests-join-files", "tests-join-ran"]));
      expect(
        await after(() => {
          tamper(item, 1, { assigned: [] });
        }),
      ).toEqual(expect.arrayContaining(["tests-join-files", "tests-join-ran"]));
      expect(
        await after(() => {
          tamper(item, 1, { total: saved(item, 1).total + 1 });
        }),
      ).toEqual(["tests-join-total"]);
      // Consistent partials over the wrong blob: the merged results are checked too.
      expect(
        await after(() => {
          cpSync(join(folder(1), "blob-1.json"), join(folder(2), "blob-2.json"));
        }),
      ).toEqual(expect.arrayContaining(["tests-join-files"]));
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "fails when Vitest cannot merge the blobs",
    async () => {
      const item = await sharded();
      const result = await joined(item, { ...FILES, mergeFails: true });
      expect(result.verdict).toBe("fail");
      expect(rulesOf(result)).toEqual(["vitest-failed"]);
      expect(result.artifacts).toEqual({});
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "keeps what a shard found when the join cannot add the partials up",
    async () => {
      const fake = withTwo("fail");
      const item = real();
      await shard(item, fake, 2, 2);
      expect(rulesOf(await joined(item, fake))).toEqual(
        expect.arrayContaining(["tests-join-shards", "test-failed"]),
      );
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "has a shard with no file to run say so, and joins without its blob",
    async () => {
      const fake: Fake = { files: { "src/one.test.ts": "pass" } };
      const item = await sharded(fake, 4);
      const result = await joined(item, fake);
      expect(rulesOf(result)).toEqual([]);
      // A shard that ran nothing takes no coverage away from the others.
      expect(Object.keys(result.artifacts)).toEqual(expect.arrayContaining(["lcov"]));
      expect([1, 2, 3, 4].map((index) => saved(item, index).total).sort()).toEqual([0, 0, 0, 1]);
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "fails with zero-tests where there is no test file, in a shard and at the join",
    async () => {
      const fake: Fake = { files: {} };
      const item = real();
      expect(rulesOf(await shard(item, fake, 1, 2))).toEqual(["zero-tests"]);
      expect(rulesOf(await joined(item, fake))).toEqual(["zero-tests"]);
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "refuses a join that is not given the shards' tests, and one whose directory holds none",
    async () => {
      const item = real();
      const missing = await joined(item, FILES, null);
      expect(missing.verdict).toBe("fail");
      expect(rulesOf(missing)).toEqual(["tests-join-missing"]);
      expect(rulesOf(await joined(item, FILES, "nowhere"))).toEqual(
        expect.arrayContaining(["tests-join-shards", "tests-join-files"]),
      );
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "keeps a finding only a shard saw, ignores a stray file among the downloads, and names an unreadable partial",
    async () => {
      const item = await sharded();
      writeFileSync(join(item.project.dir, DOWNLOADS, "stray"), "");
      expect(rulesOf(await joined(item, FILES))).toEqual([]);
      const kept = { tool: "vitest", rule: "vitest-run-failed", verdict: "fail", message: "kept" };
      const before = saved(item, 1);
      writeFileSync(partialPath(item, 1), JSON.stringify({ ...before, findings: [kept] }));
      const result = await joined(item, FILES);
      expect(result.verdict).toBe("fail");
      expect(result.findings.map((one) => one.message)).toEqual(["kept"]);
      writeFileSync(partialPath(item, 1), "{");
      const folder = join(item.project.dir, DOWNLOADS, "s1");
      expect((await joined(item, FILES)).findings[0]?.message).toBe(
        `${folder} holds no readable tests-partial.json`,
      );
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "makes the out directory it needs",
    async () => {
      const item = real();
      rmSync(item.outDir, { recursive: true });
      expect((await shard(item, FILES, 1, 2)).verdict).toBe("pass");
      cpSync(join(item.project.dir, DOWNLOADS), join(item.project.dir, "kept"), {
        recursive: true,
      });
      rmSync(item.outDir, { recursive: true });
      expect(rulesOf(await joined(item, FILES, "kept"))).toContain("tests-join-shards");
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "hands on no coverage where the partials do not add up, though the blobs merge",
    async () => {
      const item = await sharded();
      expect(Object.keys((await joined(item, FILES)).artifacts)).toContain("coverage-json");
      tamper(item, 1, { total: saved(item, 1).total + 1 });
      const result = await joined(item, FILES);
      expect(rulesOf(result)).toEqual(["tests-join-total"]);
      expect(existsSync(join(item.outDir, "tests", "coverage", "lcov.info"))).toBe(true);
      expect(Object.keys(result.artifacts)).not.toContain("lcov");
      expect(Object.keys(result.artifacts)).not.toContain("coverage-json");
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "keeps coverage where one run would: a skipped test fails the layer and still leaves a report",
    async () => {
      const fake = withTwo("skip");
      const item = await sharded(fake);
      const result = await joined(item, fake);
      expect(rulesOf(result)).toEqual(["skipped-test"]);
      expect(Object.keys(result.artifacts)).toEqual(
        expect.arrayContaining(["lcov", "coverage-json"]),
      );
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "refuses a share whose blob carries no coverage",
    async () => {
      const item = await sharded();
      const blob = join(item.project.dir, DOWNLOADS, "s2", "blob-2.json");
      const left = readFileSync(blob, "utf8");
      const without = async (
        change: (table: unknown[], root: unknown[]) => void,
      ): Promise<void> => {
        const table = [...arrayOf(parseJson(left))];
        const root = [...arrayOf(table[0])];
        change(table, root);
        table[0] = root;
        writeFileSync(blob, JSON.stringify(table));
        const result = await joined(item, FILES);
        expect(result.findings.map((one) => `${one.rule}: ${one.message}`)).toEqual([
          "tests-join-coverage: shard 2's blob carries no coverage",
        ]);
        expect(result.artifacts).toEqual({});
      };
      await without((table, root) => {
        table[Number(root[3])] = {};
      });
      await without((_table, root) => {
        root[3] = null;
      });
    },
    REAL_TOOL_TIMEOUT,
  );

  it.each([
    ["with its findings", false],
    ["with its findings emptied", true],
  ])(
    "takes no share's word that coverage was reported, %s",
    async (_label, emptied) => {
      const fake = withTwo("fail");
      const item = await sharded(fake);
      for (const index of [1, 2]) {
        const forged = {
          ...saved(item, index),
          coverage: true,
          ...(emptied ? { findings: [] } : {}),
        };
        writeFileSync(partialPath(item, index), JSON.stringify(forged));
      }
      const result = await joined(item, fake);
      expect(rulesOf(result)).toEqual(["test-failed"]);
      expect(Object.keys(result.artifacts)).toContain("vitest-json");
      expect(Object.keys(result.artifacts)).not.toContain("lcov");
      expect(Object.keys(result.artifacts)).not.toContain("coverage-json");
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "hands coverage on from failing tests where the checkout's config asks for it",
    async () => {
      const fake = { ...withTwo("fail"), reportOnFailure: true };
      const item = await sharded(fake);
      const result = await joined(item, fake);
      expect(rulesOf(result)).toEqual(["test-failed"]);
      expect(Object.keys(result.artifacts)).toEqual(
        expect.arrayContaining(["lcov", "coverage-json"]),
      );
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "hands on no coverage where a file did not load, though no test failed",
    async () => {
      const fake = withTwo("unloadable");
      const item = await sharded(fake);
      const result = await joined(item, fake);
      expect(rulesOf(result)).toEqual(["suite-failed"]);
      expect(Object.keys(result.artifacts)).not.toContain("lcov");
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "hands on no coverage where a test failed, whatever its suite says",
    async () => {
      const fake = withTwo("quiet-fail");
      const item = await sharded(fake);
      const result = await joined(item, fake);
      expect(rulesOf(result)).toEqual(["test-failed"]);
      expect(Object.keys(result.artifacts)).not.toContain("lcov");
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "reads nothing an earlier run left in the tests directory",
    async () => {
      const item = real();
      mkdirSync(join(item.outDir, "tests"), { recursive: true });
      writeFileSync(join(item.outDir, "tests", "stale"), "");
      await shard(item, FILES, 1, 2);
      expect(existsSync(join(item.outDir, "tests", "stale"))).toBe(false);
    },
    REAL_TOOL_TIMEOUT,
  );
});

/** The order the shard config's sequencer gives six files, three of them assigned, run by Node as Vitest would. */
function sortedBy(item: Project, sequence: Record<string, unknown>, own = ""): string[] {
  const directory = join(item.outDir, "order");
  mkdirSync(directory, { recursive: true });
  const list = join(directory, "files.json");
  writeFileSync(list, JSON.stringify(["a", "b", "c", "d", "e", "f"]));
  writeKitConfig(item.project.dir, directory);
  if (own !== "") writeFileSync(join(directory, "vitest.config.mjs"), own);
  const config = writeShardConfig(item.project.dir, directory, list);
  const script = [
    'import { join } from "node:path";',
    `const { default: load } = await import(${JSON.stringify(pathToFileURL(config).href)});`,
    "const { test } = await load({});",
    `const sequencer = new test.sequence.sequencer({ config: { sequence: ${JSON.stringify(sequence)} }, cache: { getTestSpecificationResult: () => ({ failed: false, duration: 0 }) } });`,
    'const spec = (name) => ({ moduleId: join(process.cwd(), name), project: { name: "", config: { isolate: true, sequence: { groupOrder: 0 } } } });',
    'const sorted = await sequencer.sort(["z", "f", "e", "d", "c", "b", "a", "y"].map(spec));',
    "console.log(JSON.stringify(sorted.map((one) => one.moduleId.slice(process.cwd().length + 1))));",
  ].join("\n");
  const run = spawnSync("node", ["--input-type=module", "-e", script], {
    cwd: item.project.dir,
    encoding: "utf8",
    timeout: REAL_TOOL_TIMEOUT,
  });
  expect(run.stderr).toBe("");
  return arrayOf(parseJson(run.stdout)).map(String);
}

describe("the shard config's sequencer", () => {
  it(
    "keeps the assigned files only, shuffled by the seed: one seed replays and another differs",
    () => {
      const item = real();
      const one = sortedBy(item, { shuffle: true, seed: 1 });
      expect([...one].sort()).toEqual(["a", "b", "c", "d", "e", "f"]);
      expect(sortedBy(item, { shuffle: true, seed: 1 })).toEqual(one);
      expect(sortedBy(item, { shuffle: true, seed: 2 })).not.toEqual(one);
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "keeps a sequencer of the project's own, over the assigned files",
    () => {
      const item = real();
      const own = [
        "class Own { constructor(ctx) { this.ctx = ctx; } async sort(specs) { return [...specs].reverse(); } }",
        "export default { test: { sequence: { sequencer: Own } } };",
      ].join("\n");
      expect(sortedBy(item, { shuffle: true, seed: 1 }, own)).toEqual([
        "a",
        "b",
        "c",
        "d",
        "e",
        "f",
      ]);
    },
    REAL_TOOL_TIMEOUT,
  );
});

/** A vitest that lists `src/one.test.ts`, or answers its listing as told; any run after it does not finish. */
const listing =
  (
    answer: { readonly code: number; readonly stderr: string } | undefined,
    seen: string[][] = [],
  ): Exec =>
  (_command, args) => {
    seen.push([...args].slice(1));
    const json = args.find((arg) => arg.startsWith("--json="))?.slice("--json=".length);
    if (answer === undefined || json === undefined) {
      return Promise.resolve({ code: null, stdout: "", stderr: "", failure: "tool-timeout" });
    }
    writeFileSync(json, JSON.stringify([{ file: "src/one.test.ts" }]));
    return Promise.resolve({ ...answer, stdout: "" });
  };

describe("a shard or a join whose vitest does not answer", () => {
  const timedOut = [
    { rule: "tool-timeout", message: "vitest did not finish in time and was killed" },
  ];
  const run = (item: Project, exec: Exec, join_: boolean): Promise<LayerResult> => {
    const context = contextFor(item, exec);
    return join_
      ? runJoin(context, kitOf(context), "y")
      : runShard(context, kitOf(context), { index: 1, count: 1 });
  };

  it.each([false, true])("says so when the listing does not finish (join: %s)", async (join_) => {
    const result = await run(real(), listing(undefined), join_);
    expect(result).toMatchObject({ verdict: "fail", findings: timedOut });
  });

  it.each([false, true])("fails when vitest cannot list the files (join: %s)", async (join_) => {
    const result = await run(real(), listing({ code: 1, stderr: "bad config" }), join_);
    expect(result.findings).toMatchObject([
      { rule: "tests-list", message: "vitest did not list the test files: bad config" },
    ]);
  });

  it("lists the files with the gate's config, and says so when the run does not finish", async () => {
    const item = real();
    const seen: string[][] = [];
    const result = await run(item, listing({ code: 0, stderr: "" }, seen), false);
    expect(result).toMatchObject({ verdict: "fail", findings: timedOut });
    expect(result.findings.map((one) => one.tool)).toEqual(["vitest"]);
    expect(seen[0]).toEqual([
      "list",
      "--config=.web-tops/out/tests/vitest.config.mjs",
      "--filesOnly",
      `--json=${join(item.outDir, "tests", "files-listed.json")}`,
    ]);
  });

  it(
    "says a join without the shards' tests needs --join-tests",
    async () => {
      const context = contextFor(real(), listing(undefined));
      const result = await runJoin(context, kitOf(context), undefined);
      expect(result.findings).toMatchObject([
        {
          rule: "tests-join-missing",
          message: "--join needs --join-tests <dir>, the shards' test partials",
        },
      ]);
    },
    REAL_TOOL_TIMEOUT,
  );
});

/** What loading the gate's config records for the join, run by Node as Vitest would load it. */
function recorded(config: string): string {
  const item = real({ "vitest.config.mjs": config });
  const directory = join(item.outDir, "recorded");
  mkdirSync(directory, { recursive: true });
  const path = writeKitConfig(item.project.dir, directory);
  const script = `const { default: load } = await import(${JSON.stringify(pathToFileURL(path).href)});\nawait load({ command: "serve", mode: "test" });`;
  const run = spawnSync("node", ["--input-type=module", "-e", script], {
    cwd: item.project.dir,
    encoding: "utf8",
    timeout: REAL_TOOL_TIMEOUT,
  });
  expect(run.stderr).toBe("");
  return str(readFileSync(join(directory, "report-on-failure"), "utf8"), "");
}

describe("the gate's config records coverage.reportOnFailure for the join", () => {
  it("records it as unset until the config has loaded", () => {
    const item = real();
    writeKitConfig(item.project.dir, item.outDir);
    expect(readFileSync(join(item.outDir, "report-on-failure"), "utf8")).toBe("false");
  });

  it.each([
    ["export default { test: { coverage: { reportOnFailure: true } } };", "true"],
    ["export default { test: { coverage: { reportOnFailure: false } } };", "false"],
    ["export default {};", "false"],
  ])(
    "%s records %s",
    (config, expected) => {
      expect(recorded(config)).toBe(expected);
    },
    REAL_TOOL_TIMEOUT,
  );
});

describe("where the shard's config finds vitest/node", () => {
  it("is the installed vitest's own file, and the bare name where there is none", () => {
    const item = real();
    const pkg = join(item.project.dir, "node_modules", "vitest", "package.json");
    const own = createRequire(realpathSync(pkg)).resolve("vitest/node");
    expect(vitestNodeUrl(item.project.dir)).toBe(pathToFileURL(own).href);
    expect(vitestNodeUrl(join(item.project.dir, "nowhere"))).toBe("vitest/node");
  });

  it("resolves it from inside the installed package, where a store keeps it away from its dependents", () => {
    const item = realProject({}, "none");
    projects.push(item);
    const dir = item.project.dir;
    // Outside the project, so that nothing but the package itself leads back to it.
    const outside = realProject({}, "none");
    projects.push(outside);
    const store = join(outside.project.dir, "kept");
    mkdirSync(store, { recursive: true });
    writeFileSync(
      join(store, "package.json"),
      '{ "name": "vitest", "exports": { "./node": "./node.js" } }',
    );
    writeFileSync(join(store, "node.js"), "");
    mkdirSync(join(dir, "node_modules"));
    symlinkSync(store, join(dir, "node_modules", "vitest"));
    expect(vitestNodeUrl(dir)).toBe(pathToFileURL(join(realpathSync(store), "node.js")).href);
  });

  it("writes the config as lines, beside the gate's own", () => {
    const item = real();
    const path = writeShardConfig(item.project.dir, item.outDir, "files.json");
    expect(path).toBe(join(item.outDir, "vitest.shard.config.mjs"));
    expect(readFileSync(path, "utf8")).toContain('\nimport base from "./vitest.config.mjs";\n');
  });
});
