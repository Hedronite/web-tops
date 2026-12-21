import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadTypeScript } from "../../complexity/index.ts";
import { cfg } from "../../gate/testkit.ts";
import type { Exec, ExecOptions, ExecResult, LayerContext, LayerResult } from "../../gate/types.ts";
import { budgetLeft, mutationLayer, readReport } from "./index.ts";
import { writeSentinel } from "./sentinel.ts";
import { writePartial } from "./partial.ts";
import { readPartial, zeroCounts, type ShardMeta } from "./partial.ts";
import { hashEntries, shardOf } from "./shard.ts";
import { VACUOUS } from "./failed.ts";

/**
 * RW16 in process: the one retry a vacuous slice may earn, its record, its budget, and the paths the layer writes.
 * The unrelated helpers this run would otherwise execute are mocked out, so the tests judge this layer's own code.
 */

vi.mock("./cpus.ts", () => ({ usableWorkers: () => 2 }));
vi.mock("../coverage/scope.ts", () => ({ excludesOf: () => [], inScope: () => true }));

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const BUDGET = 30 * 60 * 1000;
const OK: ExecResult = { code: 0, stdout: "", stderr: "" };
const NO_TESTS_TEXT =
  "No tests were executed. Stryker will exit prematurely. Please check your configuration.";
const SENTINEL_CONFIG = ".web-tops/out/mutation/sentinel/vitest.sentinel.config.mjs";

/** A Stryker report with one NoCoverage mutant of the project's one-line `price` constant. */
function noCoverageReport(): string {
  return JSON.stringify({
    files: {
      "src/price.ts": {
        mutants: [
          {
            mutatorName: "ArithmeticOperator",
            replacement: "2",
            status: "NoCoverage",
            location: {
              start: { line: 1, column: 22 },
              end: { line: 1, column: 23 },
            },
          },
        ],
      },
    },
  });
}

function put(dir: string, file: string, text: string): void {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
}

/** A project with TypeScript and a Stryker the layer can resolve, as the real tools would be. */
function project(files: readonly string[] = ["src/price.ts"]): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-rw16-"));
  dirs.push(dir);
  mkdirSync(join(dir, "node_modules"), { recursive: true });
  symlinkSync(
    join(resolve(import.meta.dirname, "../../.."), "node_modules", "typescript"),
    join(dir, "node_modules", "typescript"),
  );
  put(
    dir,
    "node_modules/@stryker-mutator/core/package.json",
    JSON.stringify({ name: "@stryker-mutator/core", bin: { stryker: "bin/stryker.js" } }),
  );
  put(dir, "node_modules/@stryker-mutator/core/bin/stryker.js", "");
  for (const name of ["typescript-checker", "vitest-runner"]) {
    put(
      dir,
      `node_modules/@stryker-mutator/${name}/package.json`,
      JSON.stringify({ name: `@stryker-mutator/${name}`, main: "index.js" }),
    );
    put(dir, `node_modules/@stryker-mutator/${name}/index.js`, "export {};\n");
  }
  for (const file of files) put(dir, file, "export const price = 1;\n");
  put(dir, ".web-tops/out/tests/vitest.config.mjs", "export default {};\n");
  return dir;
}

/** A slice no test is related to, as Stryker 10.1.1 fails it: exit 1, the error in both streams, its counts on stdout. */
function dryRunFailure(mutants: number): ExecResult {
  return {
    code: 1,
    stdout: [
      "00:16:02 (91000) INFO ProjectReader Found 1 of 6 file(s) to be mutated.",
      `00:16:02 (91000) INFO Instrumenter Instrumented 1 source file(s) with ${String(mutants)} mutant(s)`,
      "00:16:03 (91008) WARN VitestTestRunner Vitest failed to find test files related to mutated files.",
      "00:16:03 (91000) INFO DryRunExecutor No tests were found",
      `00:16:03 (91000) ERROR Stryker ${NO_TESTS_TEXT}`,
    ].join("\n"),
    stderr: [
      `ConfigError: ${NO_TESTS_TEXT}`,
      "    at DryRunExecutor.execute (file:///3-dry-run-executor.js:47:19)",
    ].join("\n"),
  };
}

function pause(ms: number): Promise<void> {
  return new Promise((done) => {
    setTimeout(done, ms);
  });
}

interface Step {
  readonly result: ExecResult;
  /** The report this step writes, where the config the layer just wrote says it goes. */
  readonly report?: string;
  readonly pauseMs?: number;
}

/** Reads the config the layer just wrote, keeps it, and writes the step's report where it says. */
function recordConfig(
  configs: unknown[],
  cwd: string | undefined,
  config: string | undefined,
  report: string | undefined,
): void {
  if (cwd === undefined || config === undefined) {
    return;
  }
  const written: unknown = JSON.parse(readFileSync(join(cwd, config), "utf8"));
  configs.push(written);
  writeReport(cwd, config, report);
}

/** Writes the report where the generated config says Stryker would. */
function writeReport(cwd: string, config: string, report: string | undefined): void {
  if (report === undefined) {
    return;
  }
  const written: unknown = JSON.parse(readFileSync(join(cwd, config), "utf8"));
  const reporter: unknown = Reflect.get(Object(written), "jsonReporter");
  put(cwd, String(Reflect.get(Object(reporter), "fileName")), report);
}

async function answer(step: Step | undefined): Promise<ExecResult> {
  if (step === undefined) {
    return OK;
  }
  if (step.pauseMs !== undefined) {
    await pause(step.pauseMs);
  }
  return step.result;
}

interface Run {
  readonly calls: { command: string; args: readonly string[]; timeoutMs: number | undefined }[];
  readonly exec: Exec;
}

/** An exec that answers its Stryker calls with each step in turn, writing that step's report where the config says. */
function stagedExec(
  files: readonly string[],
  steps: readonly Step[],
): Run & { readonly configs: readonly unknown[] } {
  const calls: Run["calls"] = [];
  const configs: unknown[] = [];
  const note = (command: string, args: readonly string[], timeoutMs: number | undefined): void => {
    calls.push({ command, args, timeoutMs });
  };
  let at = 0;
  /** One Stryker call: keep the config it was given, write the step's report, and answer it. */
  const strykerStep = async (
    args: readonly string[],
    options: ExecOptions | undefined,
  ): Promise<ExecResult> => {
    const step = steps[Math.min(at, steps.length - 1)];
    at += 1;
    recordConfig(configs, options?.cwd, args.at(-1), step?.report);
    return answer(step);
  };
  const exec: Exec = async (command, args, options) => {
    note(command, args, options?.timeoutMs);
    if (command === "git") {
      return { code: 0, stdout: files.map((file) => `${file}\0`).join(""), stderr: "" };
    }
    return strykerStep(args, options);
  };
  return { calls, exec, configs };
}

function contextFor(dir: string, exec: Exec, over: Partial<LayerContext> = {}): LayerContext {
  return {
    cwd: dir,
    config: cfg({ mutation: { scope: "all", maxSurvivors: 0, timeBudgetMinutes: 30 } }),
    base: "origin/main",
    enforce: "hard",
    env: {},
    exec,
    outDir: join(dir, ".web-tops", "out"),
    artifacts: new Map([["vitest-config", join(dir, ".web-tops/out/tests/vitest.config.mjs")]]),
    ...over,
  };
}

const vitestOf = (config: unknown): unknown => Reflect.get(Object(config), "vitest");
const relatedOf = (config: unknown): unknown => Reflect.get(Object(vitestOf(config)), "related");
const hasAllowEmpty = (config: unknown): boolean => JSON.stringify(config).includes("allowEmpty");
const partialPath = (dir: string): string =>
  join(dir, ".web-tops", "out", "mutation", "partial.json");
const readJson = (path: string): unknown => {
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  return value;
};
const strykerCalls = (run: Run): Run["calls"] =>
  run.calls.filter((call) => call.command === "node");
const SHARD_ONE = { shard: { index: 1, count: 1 } };
const META: ShardMeta = {
  shard: 1,
  shards: 1,
  base: "abc1234",
  entriesHash: "0".repeat(64),
  entriesCount: 1,
  shardEntries: ["src/price.ts"],
};

/** The retry is said in the report, exactly, and never by an `allowEmpty` a project could reach for. */
function expectRetryFinding(result: LayerResult): void {
  const retry = result.findings.find((item) => item.rule === "dry-run-retry");
  expect(retry).toMatchObject({ tool: "stryker", verdict: "pass" });
  expect(retry?.message).toBe(
    "no test is related to the 1 entries and they hold 0 mutants: " +
      "Stryker's dry run ran once more with vitest.related=false",
  );
}

/** The first run takes the budget; the retry only what the first left of it. */
function expectTimeouts(calls: Run["calls"]): void {
  expect(calls[0]?.timeoutMs).toBe(BUDGET);
  const left = calls[1]?.timeoutMs ?? 0;
  expect(left).toBeLessThanOrEqual(BUDGET);
  expect(left).toBeGreaterThan(BUDGET - 1000);
}

/** The retry turns only the runner's related tests off, and neither config sets allowEmpty. */
function expectConfigs(configs: readonly unknown[]): void {
  for (const config of configs) {
    expect(hasAllowEmpty(config)).toBe(false);
    expect(config).not.toHaveProperty("allowEmpty");
  }
  expect(relatedOf(configs[0])).toBeUndefined();
  expect(relatedOf(configs[1])).toBe(false);
}

function expectSentinelFinding(result: LayerResult): void {
  const retry = result.findings.find((item) => item.rule === "dry-run-retry");
  expect(retry).toMatchObject({ tool: "stryker", verdict: "pass" });
  expect(retry?.message).toBe(
    "no test is related to the 1 entries and they hold 5 mutants: " +
      "Stryker's dry run ran once more with a one-test sentinel config " +
      "(.web-tops/out/mutation/sentinel/vitest.sentinel.config.mjs)",
  );
}

/** Both runs are in the time, and the partial says the dry run was run again. */
function expectSpent(result: LayerResult, dir: string): void {
  expect(result.times).toMatchObject({ budget_ms: BUDGET });
  expect(result.times?.stryker_ms ?? 0).toBeGreaterThanOrEqual(20);
  expect(readJson(partialPath(dir))).toMatchObject({
    dryRunRetry: "related-false",
    vacuous: true,
    time: result.times,
    counts: { killed: 0, survived: 0, no_coverage: 0 },
  });
}

describe("RW16 a slice whose files no test is related to", () => {
  it("runs its dry run once more without related tests when the same run made 0 mutants, and the slice is vacuous", async () => {
    const dir = project();
    const run = stagedExec(
      ["src/price.ts"],
      [
        { result: dryRunFailure(0), pauseMs: 10 },
        { report: '{"files":{}}', result: OK, pauseMs: 15 },
      ],
    );
    const result = await mutationLayer.run(contextFor(dir, run.exec, SHARD_ONE));
    expect(result.verdict).toBe("vacuous");
    expectRetryFinding(result);
    const calls = strykerCalls(run);
    expect(calls).toHaveLength(2);
    expectTimeouts(calls);
    expectConfigs(run.configs);
    expectSpent(result, dir);
  });

  it("runs its dry run once more with the one-test sentinel when it holds mutants, and keeps NoCoverage", async () => {
    const dir = project();
    const run = stagedExec(
      ["src/price.ts"],
      [
        { result: dryRunFailure(5), pauseMs: 10 },
        { report: noCoverageReport(), result: OK, pauseMs: 15 },
      ],
    );
    const result = await mutationLayer.run(contextFor(dir, run.exec, SHARD_ONE));
    expect(result.verdict).toBe("pass");
    expect(result.metrics?.mutation).toMatchObject({ killed: 0, survived: 0, no_coverage: 1 });
    expect(result.findings.some((item) => item.rule === "no-coverage")).toBe(true);
    expect(result.findings.some((item) => item.rule === "survived")).toBe(false);
    expectSentinelFinding(result);
    const calls = strykerCalls(run);
    expect(calls).toHaveLength(2);
    expectTimeouts(calls);
    expect(run.configs).toHaveLength(2);
    expect(hasAllowEmpty(run.configs[0])).toBe(false);
    expect(hasAllowEmpty(run.configs[1])).toBe(false);
    expect(relatedOf(run.configs[0])).toBeUndefined();
    expect(relatedOf(run.configs[1])).toBe(false);
    expect(Reflect.get(Object(vitestOf(run.configs[1])), "configFile")).toBe(SENTINEL_CONFIG);
    const sentinelDir = join(dir, ".web-tops", "out", "mutation", "sentinel");
    const testText = readFileSync(join(sentinelDir, "sentinel.mjs"), "utf8");
    expect(testText).toContain("expect(1).toBe(1)");
    expect(testText).not.toContain("price");
    const setup = readFileSync(join(sentinelDir, "sentinel-setup.mjs"), "utf8");
    expect(setup).toContain("globalThis.__stryker__ ??= {};");
    expect(setup).toContain(
      "globalThis.__stryker__.mutantCoverage ??= { static: {}, perTest: {} };",
    );
    const configText = readFileSync(join(sentinelDir, "vitest.sentinel.config.mjs"), "utf8");
    expect(configText).toContain(JSON.stringify(".web-tops/out/mutation/sentinel/sentinel.mjs"));
    expect(configText).toContain(
      JSON.stringify(".web-tops/out/mutation/sentinel/sentinel-setup.mjs"),
    );
    expect(configText).toContain('environment: "node"');
    expect(configText).toContain(JSON.stringify(join(sentinelDir, "module-cache")));
    expect(configText).not.toContain("import");
    expect(result.times).toMatchObject({ budget_ms: BUDGET });
    expect(result.times?.stryker_ms ?? 0).toBeGreaterThanOrEqual(20);
    expect(readJson(partialPath(dir))).toMatchObject({
      dryRunRetry: "sentinel",
      vacuous: false,
      time: result.times,
      counts: { killed: 0, survived: 0, no_coverage: 1 },
    });
  });

  it("writes the exact sentinel files, creating every missing directory", () => {
    const dir = project();
    const outDir = join(dir, "nested", "out");
    const config = writeSentinel(dir, outDir);
    expect(config).toBe("nested/out/mutation/sentinel/vitest.sentinel.config.mjs");
    const sentinelDir = join(outDir, "mutation", "sentinel");
    expect(readFileSync(join(sentinelDir, "sentinel.mjs"), "utf8")).toBe(
      [
        'import { expect, it } from "vitest";',
        'it("sentinel", () => { expect(1).toBe(1); });',
        "",
      ].join("\n"),
    );
    expect(readFileSync(join(sentinelDir, "sentinel-setup.mjs"), "utf8")).toBe(
      [
        "globalThis.__stryker__ ??= {};",
        "globalThis.__stryker__.mutantCoverage ??= { static: {}, perTest: {} };",
        "",
      ].join("\n"),
    );
    expect(readFileSync(join(sentinelDir, "vitest.sentinel.config.mjs"), "utf8")).toBe(
      [
        "export default {",
        "  test: {",
        '    include: ["nested/out/mutation/sentinel/sentinel.mjs"],',
        '    setupFiles: ["nested/out/mutation/sentinel/sentinel-setup.mjs"],',
        '    environment: "node",',
        '    forceRerunTriggers: ["**/*"],',
        `    fsModuleCachePath: ${JSON.stringify(join(sentinelDir, "module-cache"))},`,
        "  },",
        "};",
        "",
      ].join("\n"),
    );
  });

  it("accepts a sentinel retry in a shard join and names it in the join findings", async () => {
    const dir = project();
    const entries = ["src/price.ts:1-1", "src/other.ts:1-1"];
    const joinDir = join(dir, ".web-tops", "out", "shards");
    mkdirSync(joinDir, { recursive: true });
    const base = {
      version: 1,
      shards: 2,
      base: "abc1234",
      entriesHash: hashEntries(entries),
      entriesCount: entries.length,
      counts: { ...zeroCounts(), killed: 1 },
      survivors: [],
      excluded: 0,
      unknown: [],
      timedOut: false,
      starved: false,
      vacuous: false,
      time: { stryker_ms: 1, budget_ms: 10 },
    };
    writeFileSync(
      join(joinDir, "1.json"),
      JSON.stringify({
        ...base,
        shard: 1,
        shardEntries: shardOf(entries, 1, 2),
        dryRunRetry: "sentinel",
      }),
    );
    writeFileSync(
      join(joinDir, "2.json"),
      JSON.stringify({ ...base, shard: 2, shardEntries: shardOf(entries, 2, 2) }),
    );
    const result = await mutationLayer.run(contextFor(dir, stagedExec([], []).exec, { joinDir }));
    expect(result.verdict).toBe("pass");
    const retry = result.findings.find((item) => item.rule === "dry-run-retry");
    expect(retry).toMatchObject({ tool: "stryker", verdict: "pass" });
    expect(retry?.message).toContain("shard 1/2");
    expect(retry?.message).toContain("one-test sentinel config");
  });

  it("judges the sentinel report unsharded and fails on a NoCoverage mutant", async () => {
    const dir = project();
    const run = stagedExec(
      ["src/price.ts"],
      [{ result: dryRunFailure(5) }, { report: noCoverageReport(), result: OK }],
    );
    const result = await mutationLayer.run(contextFor(dir, run.exec));
    expect(result.verdict).toBe("fail");
    expect(result.metrics?.mutation).toMatchObject({ killed: 0, survived: 0, no_coverage: 1 });
    expect(result.findings.some((item) => item.rule === "no-coverage")).toBe(true);
    expect(result.findings.some((item) => item.rule === "survived")).toBe(false);
    expectSentinelFinding(result);
    expect(strykerCalls(run)).toHaveLength(2);
  });

  it("stays red, and never retries, for another ConfigError or a failure that is not the dry run's", async () => {
    const other = {
      code: 1,
      stdout: "00:00:01 (1) ERROR Stryker Something else went wrong\n",
      stderr: "ConfigError: something else went wrong\n",
    };
    for (const step of [
      other,
      { code: 1, stdout: "00:00:01 (1) ERROR Stryker Vitest failed\n", stderr: "boom\n" },
    ]) {
      const dir = project();
      const run = stagedExec(
        ["src/price.ts"],
        [{ result: step }, { report: '{"files":{}}', result: step }],
      );
      const judged = await mutationLayer.run(contextFor(dir, run.exec, SHARD_ONE));
      expect(judged.verdict).toBe("fail");
      expect(judged.findings.some((item) => item.rule === "dry-run-retry")).toBe(false);
      expect(strykerCalls(run)).toHaveLength(1);
    }
  });

  it("never retries when the instrumenter's line is missing, malformed, or repeated", async () => {
    for (const mutants of [0, 5]) {
      const exact = dryRunFailure(mutants);
      const cases = [
        exact.stdout
          .split("\n")
          .filter((line) => !line.includes("INFO Instrumenter"))
          .join("\n"),
        exact.stdout.replace(
          /Instrumented 1 source file\(s\) with \d+ mutant\(s\)/u,
          "Instrumented nope",
        ),
        `${exact.stdout}\n00:16:04 (91000) INFO Instrumenter Instrumented 1 source file(s) with ${String(mutants)} mutant(s)`,
      ];
      for (const stdout of cases) {
        const dir = project();
        const run = stagedExec(
          ["src/price.ts"],
          [{ result: { ...exact, stdout } }, { report: '{"files":{}}', result: OK }],
        );
        const judged = await mutationLayer.run(contextFor(dir, run.exec, SHARD_ONE));
        expect(judged.verdict).toBe("fail");
        expect(judged.findings.some((item) => item.rule === "dry-run-retry")).toBe(false);
        expect(strykerCalls(run)).toHaveLength(1);
      }
    }
  });

  it("stays red when the retry itself fails, and still says it retried", async () => {
    for (const mutants of [0, 5]) {
      const dir = project();
      const run = stagedExec(
        ["src/price.ts"],
        [
          { result: dryRunFailure(mutants) },
          {
            result: {
              code: 1,
              stdout: "00:00:02 (1) INFO DryRunExecutor Initial test run failed\n",
              stderr: "dry run failed: nozzle\n",
            },
          },
        ],
      );
      const result = await mutationLayer.run(contextFor(dir, run.exec, SHARD_ONE));
      expect(result.verdict).toBe("fail");
      expect(result.findings.some((item) => item.rule === "dry-run-retry")).toBe(true);
      expect(result.findings.some((item) => item.rule === "stryker-failed")).toBe(true);
      expect(strykerCalls(run)).toHaveLength(2);
      expect(() => readFileSync(partialPath(dir))).toThrow();
    }
  });

  it("is not-evaluated, with a timed-out partial, when the first run is cut at the budget", async () => {
    const dir = project();
    const run = stagedExec(
      ["src/price.ts"],
      [{ result: { ...OK, code: null, failure: "tool-timeout" } }],
    );
    const result = await mutationLayer.run(contextFor(dir, run.exec, SHARD_ONE));
    expect(result.verdict).toBe("not-evaluated");
    expect(readJson(partialPath(dir))).toMatchObject({ timedOut: true });
  });

  it("is vacuous with no entry at all, and says nothing is in scope", async () => {
    const dir = project();
    const run = stagedExec([], [{ result: OK }]);
    const result = await mutationLayer.run(contextFor(dir, run.exec, SHARD_ONE));
    expect(result.verdict).toBe("vacuous");
    expect(result.reason).toBe(VACUOUS);
    expect(strykerCalls(run)).toHaveLength(0);
  });
});

describe("RW16 what the layer writes and asks around the run", () => {
  it("writes its config under the mutation folder, with the project's tsconfig, and its scratch beside it", async () => {
    const dir = project();
    put(dir, "tsconfig.json", JSON.stringify({ compilerOptions: {}, include: ["src"] }));
    const run = stagedExec(["src/price.ts"], [{ result: dryRunFailure(5) }]);
    await mutationLayer.run(contextFor(dir, run.exec, SHARD_ONE));
    const started = strykerCalls(run)[0];
    expect(started?.args.at(-1)).toBe(".web-tops/out/mutation/stryker.config.json");
    expect(Reflect.get(Object(run.configs[0]), "tsconfigFile")).toBe("tsconfig.json");
    expect(Reflect.get(Object(run.configs[0]), "tempDirName")).toBe(
      ".web-tops/out/mutation/.stryker-tmp",
    );
    const bare = project();
    const plain = stagedExec(["src/price.ts"], [{ result: dryRunFailure(5) }]);
    await mutationLayer.run(contextFor(bare, plain.exec, SHARD_ONE));
    expect(plain.configs[0]).not.toHaveProperty("tsconfigFile");
  });

  it("keeps every file in scope without asking the diff when the mutation scope is all", async () => {
    const dir = project();
    const run = stagedExec(["src/price.ts"], [{ result: dryRunFailure(5) }]);
    const asked: string[] = [];
    const result = await mutationLayer.run(
      contextFor(dir, run.exec, {
        ...SHARD_ONE,
        diff: () => {
          asked.push("diff");
          return Promise.reject(new Error("the diff must not be asked when the scope is all"));
        },
      }),
    );
    expect(asked).toEqual([]);
    expect(result.verdict).toBe("fail");
  });

  it("asks the diff for its entries when the scope is a diff, which are kept whole", async () => {
    const dir = project();
    const run = stagedExec(
      ["src/price.ts"],
      [{ result: dryRunFailure(5) }, { report: noCoverageReport(), result: OK }],
    );
    const result = await mutationLayer.run(
      contextFor(dir, run.exec, {
        ...SHARD_ONE,
        config: cfg({ mutation: { scope: "diff", maxSurvivors: 0, timeBudgetMinutes: 30 } }),
        diff: () =>
          Promise.resolve({
            outcome: "scope",
            scope: {
              mergeBase: "abc1234",
              files: [],
              changedFunctions: [],
              testFiles: [],
              coveredFunctions: [],
              mutate: ["src/price.ts"],
            },
          }),
      }),
    );
    expect(result.verdict).toBe("pass");
    expect(strykerCalls(run)).toHaveLength(2);
  });

  it("refuses to start without the wrapper the tests layer hands over", async () => {
    const dir = project();
    await expect(
      mutationLayer.run(contextFor(dir, stagedExec([], []).exec, { artifacts: new Map() })),
    ).rejects.toThrow("vitest-config input was not handed over");
  });

  it("fails with typescript-missing, and names the failure, when the project has no TypeScript", async () => {
    const bare = mkdtempSync(join(tmpdir(), "wt-rw16-bare-"));
    dirs.push(bare);
    const result = await mutationLayer.run(contextFor(bare, stagedExec([], []).exec));
    expect(result.findings[0]).toMatchObject({ rule: "typescript-missing", tool: "webtops" });
    expect(result.findings[0]?.message).toContain("Error");
  });
});

describe("RW16 reading a report that is not there, or not Stryker's", () => {
  const ts = loadTypeScript(process.cwd());

  it("fails output-empty for a missing report and output-unparseable for one that is not JSON", () => {
    const dir = project();
    const ctx = contextFor(dir, stagedExec([], []).exec);
    expect(readReport(ctx, ts, join(dir, "missing.json")).findings[0]?.rule).toBe("output-empty");
    put(dir, "bad.json", "not json");
    const unparseable = readReport(ctx, ts, join(dir, "bad.json"));
    expect(unparseable.findings[0]?.rule).toBe("output-unparseable");
    expect(unparseable.findings[0]?.message).toBe(
      "the mutation report is not Stryker's: it has no files",
    );
  });

  it("refuses a report whose file the project no longer has, naming the file", () => {
    const dir = project();
    const ctx = contextFor(dir, stagedExec([], []).exec);
    put(dir, "gone.json", "{}");
    const missing = readReport(ctx, ts, join(dir, "gone.json"), undefined, () => ({
      files: { "src/gone.ts": { mutants: [] } },
    }));
    expect(missing.findings[0]?.rule).toBe("output-unparseable");
    expect(missing.findings[0]?.message).toContain("src/gone.ts");
  });

  it("reads an empty report as vacuous, and its parse error by its own words", () => {
    const dir = project();
    const ctx = contextFor(dir, stagedExec([], []).exec);
    put(dir, "empty.json", "{}");
    const vacuous = readReport(ctx, ts, join(dir, "empty.json"), undefined, () => ({ files: {} }));
    expect(vacuous.verdict).toBe("vacuous");
    const broken = readReport(ctx, ts, join(dir, "empty.json"), undefined, () => {
      throw new Error("the parser said no");
    });
    expect(broken.findings[0]?.message).toBe("the parser said no");
  });
});

describe("RW16 what the one retry may spend", () => {
  it("is what the first run left, and one millisecond when it left nothing", () => {
    expect(budgetLeft({ stryker_ms: 40, budget_ms: 100 })).toBe(60);
    expect(budgetLeft({ stryker_ms: 100, budget_ms: 100 })).toBe(1);
    expect(budgetLeft({ stryker_ms: 150, budget_ms: 100 })).toBe(1);
  });
});

describe("RW16 a shard's partial carries the retry", () => {
  const read = {
    killed: 0,
    survivors: [],
    excluded: 0,
    unknown: [],
    counts: {
      killed: 0,
      timeout: 0,
      survived: 0,
      no_coverage: 0,
      runtime_error: 0,
      compile_error: 0,
      ignored: 0,
    },
  };

  it("writes dryRunRetry and the summed time beside the counts, and nothing when it did not retry", () => {
    const dir = project();
    const meta: ShardMeta = {
      ...META,
      time: { stryker_ms: 9, budget_ms: 30_000 },
      dryRunRetry: "related-false",
    };
    const file = writePartial(join(dir, ".web-tops", "out"), readPartial(meta, read, false, true));
    expect(readJson(file)).toMatchObject({
      dryRunRetry: "related-false",
      vacuous: true,
      time: { stryker_ms: 9, budget_ms: 30_000 },
    });
    const plain = writePartial(
      join(dir, ".web-tops", "plain"),
      readPartial({ ...META, time: { stryker_ms: 9, budget_ms: 30_000 } }, read, false, true),
    );
    expect(readJson(plain)).not.toHaveProperty("dryRunRetry");
  });
});
