import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statfsSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { realExec } from "../../gate/exec.ts";
import { cfg } from "../../gate/testkit.ts";
import { REAL_TOOL_TIMEOUT } from "../../gate/test-support-timeouts.ts";
import type { Exec, LayerContext, LayerResult } from "../../gate/types.ts";
import type { RawFinding } from "../../report/findings.ts";
import { writeKitConfig } from "../tests/index.ts";
import { mutationLayer } from "./index.ts";

/**
 * RW16, with the real Stryker 10.1.1 on the gate's Vitest wrapper: a shard whose slice no test is related to is run
 * again without related tests only when that same run made 0 mutants, is vacuous when it does, and stays red when the
 * slice holds mutants, when the retry fails, and when the failure is not Stryker's dry-run ConfigError.
 */

const root = resolve(import.meta.dirname, "../../..");
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The disk rule for a Stryker run: it copies the project, so a machine over 90 % full or under 15 GiB free does not run it. */
function diskProblem(): string | undefined {
  const fs = statfsSync(tmpdir());
  const free = (fs.bavail * fs.bsize) / 2 ** 30;
  const used = 1 - fs.bfree / fs.blocks;
  if (used > 0.9 || free < 15) {
    return `disk blocked for Stryker: ${(used * 100).toFixed(0)} % used, ${free.toFixed(1)} GiB free`;
  }
  return undefined;
}

/** A type-only file of `lines` lines: the instrumenter makes 0 mutants of it. */
const zeroMutant = (lines: number): string =>
  `${Array.from({ length: lines }, (_unused, index) => `export type T${String(index)} = { readonly v: string };`).join("\n")}\n`;

/** Source with arithmetic, a comparison and strings on every line: the instrumenter makes a mutant of each. */
const mutants = (lines: number): string =>
  `${Array.from({ length: lines }, (_unused, index) => `export const v${String(index)} = ${String(index)} + 1 > 2 ? "big" : "small";`).join("\n")}\n`;

/** A test that passes and imports nothing this run mutates. */
const STILL = 'import { expect, it } from "vitest";\nit("runs", () => { expect(1).toBe(1); });\n';

/** A test that fails, and imports nothing this run mutates. */
const FAILS = 'import { expect, it } from "vitest";\nit("fails", () => { expect(1).toBe(2); });\n';

/** A project under a temp dir, as a real Stryker run needs it: a repository, the kit's node_modules, a tsconfig. */
function tree(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "webtops-rw16-"));
  dirs.push(dir);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  writeFileSync(join(dir, ".gitignore"), "node_modules\n.web-tops\n");
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "rw16", private: true, type: "module" }),
  );
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2023",
        module: "ESNext",
        moduleResolution: "Bundler",
        strict: true,
        noEmit: true,
        allowImportingTsExtensions: true,
        types: [],
      },
      include: ["src"],
    }),
  );
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["add", "-A"],
    ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "base"],
  ]) {
    execFileSync("git", args, { cwd: dir, stdio: "ignore" });
  }
  return dir;
}

/** How many Stryker runs a context made, seen by the exec it hands the layer. */
interface Counted extends LayerContext {
  readonly calls: string[];
}

/** A context over one tree, with its own out directory, shard and join, and an exec that records Stryker's runs. */
function contextFor(dir: string, over: Partial<LayerContext> = {}): Counted {
  const outDir = over.outDir ?? join(dir, ".web-tops", "out");
  mkdirSync(join(outDir, "tests"), { recursive: true });
  const wrapper = writeKitConfig(dir, join(outDir, "tests"));
  const calls: string[] = [];
  const exec: Exec = (command, args, options) => {
    if (command === "node") {
      calls.push(command);
    }
    return realExec(command, args, options);
  };
  return {
    cwd: dir,
    config: cfg({ mutation: { scope: "all", maxSurvivors: 0, timeBudgetMinutes: 30 } }),
    base: "origin/main",
    enforce: "hard",
    env: { PATH: process.env["PATH"] },
    exec,
    outDir,
    artifacts: new Map([["vitest-config", wrapper]]),
    ...over,
    calls,
  };
}

const readJson = (path: string): unknown => {
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  return value;
};

/** Copies a shard's partial where the join finds it: one folder per shard, as the workflow uploads them. */
function collect(outDir: string, joinDir: string, shard: number): void {
  mkdirSync(join(joinDir, String(shard)), { recursive: true });
  copyFileSync(
    join(outDir, "mutation", "partial.json"),
    join(joinDir, String(shard), "partial.json"),
  );
}

/** Runs one shard of the four over `dir` in its own out directory, and collects what it writes. */
async function vacuousShard(dir: string, joinDir: string, index: number): Promise<unknown> {
  const outDir = join(dir, "shards", String(index), ".web-tops", "out");
  const result = await mutationLayer.run(contextFor(dir, { outDir, shard: { index, count: 4 } }));
  expect(result.verdict, `shard ${String(index)}`).toBe("vacuous");
  collect(outDir, joinDir, index);
  return readJson(join(outDir, "mutation", "partial.json"));
}

function expectFirstShard(partial: unknown): void {
  expect(partial).toMatchObject({
    shard: 1,
    shards: 4,
    shardEntries: ["src/empty.ts"],
    dryRunRetry: "related-false",
    vacuous: true,
    counts: { killed: 0, timeout: 0, survived: 0, no_coverage: 0 },
  });
  expect(partial).toMatchObject({ time: { budget_ms: 30 * 60 * 1000 } });
}

function expectEmptyShard(partial: unknown): void {
  expect(partial).toMatchObject({ shardEntries: [], vacuous: true });
  expect(partial).not.toHaveProperty("dryRunRetry");
}

function expectRetriedShard(findings: readonly RawFinding[]): void {
  const retry = findings.find((item) => item.rule === "dry-run-retry");
  expect(retry).toMatchObject({ tool: "stryker", verdict: "pass" });
  expect(retry?.message).toContain("shard 1/4");
  expect(retry?.message).toContain("vitest.related=false");
}

function expectNoRelatedFailure(result: LayerResult, calls: readonly string[]): void {
  const named = result.findings.find((item) => item.rule === "stryker-failed")?.message ?? "";
  const count = /no related tests for (\d+) mutants/u.exec(named)?.[1];
  expect(count).toBeDefined();
  expect(Number(count)).toBeGreaterThan(0);
  expect(calls).toHaveLength(1);
}

function expectMissingShard(findings: readonly RawFinding[]): void {
  expect(findings[0]).toMatchObject({ rule: "join-missing-shard" });
  expect(findings[0]?.message).toContain("missing shard 1/4");
}

/** Inside a Stryker worker this would start a second Stryker over a copy of the sandbox and measure that. */
const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;

describe.skipIf(insideStryker)("RW16 a slice with 0 mutants and no related tests", () => {
  it(
    "is vacuous unsharded and through four shards and the join, and its partial says the dry run was run again",
    async () => {
      const blocked = diskProblem();
      expect(blocked, blocked).toBeUndefined();
      const dir = tree({ "src/empty.ts": zeroMutant(1600), "src/still.test.ts": STILL });
      const unsharded = await mutationLayer.run(contextFor(dir));
      expect(unsharded.verdict).toBe("vacuous");
      expect(unsharded.findings.some((item) => item.rule === "dry-run-retry")).toBe(true);

      const joinDir = join(dir, "join");
      const first = await vacuousShard(dir, joinDir, 1);
      expectFirstShard(first);
      for (const index of [2, 3, 4]) {
        expectEmptyShard(await vacuousShard(dir, joinDir, index));
      }

      const joined = await mutationLayer.run(contextFor(dir, { joinDir }));
      expect(joined.verdict).toBe("vacuous");
      expectRetriedShard(joined.findings);
    },
    REAL_TOOL_TIMEOUT * 6,
  );
});

describe.skipIf(insideStryker)("RW16 a slice that holds mutants and no related tests", () => {
  it(
    "stays red at its shard, naming the count, never retries, writes no partial, and the join says the shard is missing",
    async () => {
      const blocked = diskProblem();
      expect(blocked, blocked).toBeUndefined();
      const dir = tree({ "src/mutants.ts": mutants(10), "src/still.test.ts": STILL });
      const unsharded = await mutationLayer.run(contextFor(dir));
      expect(unsharded.verdict).toBe("fail");
      expect(unsharded.findings.some((item) => item.rule === "dry-run-retry")).toBe(false);

      const joinDir = join(dir, "join");
      const first = contextFor(dir, {
        outDir: join(dir, "shards", "1", ".web-tops", "out"),
        shard: { index: 1, count: 4 },
      });
      const shard = await mutationLayer.run(first);
      expect(shard.verdict).toBe("fail");
      expect(shard.findings.some((item) => item.rule === "dry-run-retry")).toBe(false);
      expectNoRelatedFailure(shard, first.calls);
      expect(existsSync(join(first.outDir, "mutation", "partial.json"))).toBe(false);

      for (const index of [2, 3, 4]) {
        const outDir = join(dir, "shards", String(index), ".web-tops", "out");
        await mutationLayer.run(contextFor(dir, { outDir, shard: { index, count: 4 } }));
        collect(outDir, joinDir, index);
      }
      const joined = await mutationLayer.run(contextFor(dir, { joinDir }));
      expect(joined.verdict).toBe("fail");
      expectMissingShard(joined.findings);
    },
    REAL_TOOL_TIMEOUT * 4,
  );
});

describe.skipIf(insideStryker)("RW16 another failure at the dry run", () => {
  it(
    "stays red and is not retried when a related test fails",
    async () => {
      const blocked = diskProblem();
      expect(blocked, blocked).toBeUndefined();
      const dir = tree({
        "src/thing.ts": "export const add = (a: number, b: number): number => a + b;\n",
        "src/thing.test.ts":
          'import { expect, it } from "vitest";\nimport { add } from "./thing.ts";\nit("adds", () => { expect(add(1, 2)).toBe(4); });\n',
      });
      const context = contextFor(dir, { shard: { index: 1, count: 1 } });
      const result = await mutationLayer.run(context);
      expect(result.verdict).toBe("fail");
      expect(result.findings.some((item) => item.rule === "dry-run-retry")).toBe(false);
      expect(context.calls).toHaveLength(1);
    },
    REAL_TOOL_TIMEOUT * 2,
  );
});

describe.skipIf(insideStryker)("RW16 the retry itself fails", () => {
  it(
    "stays red, still says it ran the dry run again, and writes no partial",
    async () => {
      const blocked = diskProblem();
      expect(blocked, blocked).toBeUndefined();
      const dir = tree({ "src/empty.ts": zeroMutant(40), "src/fails.test.ts": FAILS });
      const context = contextFor(dir, { shard: { index: 1, count: 1 } });
      const result = await mutationLayer.run(context);
      expect(result.verdict).toBe("fail");
      expect(result.findings.some((item) => item.rule === "dry-run-retry")).toBe(true);
      expect(result.findings.some((item) => item.rule === "stryker-failed")).toBe(true);
      expect(context.calls).toHaveLength(2);
      expect(existsSync(join(context.outDir, "mutation", "partial.json"))).toBe(false);
    },
    REAL_TOOL_TIMEOUT * 3,
  );
});
