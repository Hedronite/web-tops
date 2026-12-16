import { PROTOCOL } from "../../config/protocol.ts";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { REAL_TOOL_TIMEOUT } from "../../gate/test-support-timeouts.ts";

/**
 * RW16 end to end: the CLI gate on a project of its own, over the real Stryker 10.1.1 and the real join. Each run is a
 * child process, so the tests here cover no kit source: the diff's mutation scope stays the layer the slice changes.
 */

const root = resolve(import.meta.dirname, "../../..");
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function put(dir: string, file: string, text: string): void {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
}

function git(dir: string, args: readonly string[]): void {
  execFileSync("git", [...args], { cwd: dir, stdio: "ignore" });
}

/** The kit's packages linked one by one, and none of its caches. */
function linkPackages(dir: string): void {
  const kit = join(root, "node_modules");
  mkdirSync(join(dir, "node_modules"));
  for (const name of readdirSync(kit).filter((entry) => !entry.startsWith(".vite"))) {
    symlinkSync(join(kit, name), join(dir, "node_modules", name));
  }
}

/** A type-only file of `lines` lines: the instrumenter makes 0 mutants of it. */
const zeroMutant = (lines: number): string =>
  `${Array.from({ length: lines }, (_unused, index) => `export type T${String(index)} = { readonly v: string };`).join("\n")}\n`;

/** Source with arithmetic, a comparison and strings on every line: the instrumenter makes a mutant of each. */
const mutants = (lines: number): string =>
  `${Array.from({ length: lines }, (_unused, index) => `export const v${String(index)} = ${String(index)} + 1 > 2 ? "big" : "small";`).join("\n")}\n`;

const STILL = 'import { expect, it } from "vitest";\nit("runs", () => { expect(1).toBe(1); });\n';
const FAILS =
  'import { expect, it } from "vitest";\nit("fails", () => { expect(process.env["STRYKER_MUTATOR_WORKER"]).toBeUndefined(); });\n';

/** The project's config: only the tests and mutation layers, so a run judges the shard and nothing else. */
const CONFIG = `${[
  'protocol: "' + PROTOCOL + '"',
  'version: "0.1.0"',
  "package: rw16",
  "class: ts-library",
  "enforce: ratchet",
  "gates:",
  "  hygiene: { enabled: false, reason: fixture }",
  "  coverage: { enabled: false, reason: fixture }",
  "  crap: { enabled: false, reason: fixture }",
  "  mutation: { scope: all, unexplained_survivors_max: 0, time_budget_minutes: 10 }",
  "layers:",
  "  size_limit: { enabled: false, reason: fixture }",
  "  package_exports: { enabled: false, reason: fixture }",
  "laws: { enabled: false, reason: fixture }",
].join("\n")}\n`;

/** A project as a real gate run needs it: a repository, the kit's packages, a tsconfig, and its own config. */
function tree(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-rw16-cli-"));
  dirs.push(dir);
  linkPackages(dir);
  put(dir, ".gitignore", "node_modules\n.web-tops\n");
  put(dir, "package.json", JSON.stringify({ name: "rw16", private: true, type: "module" }));
  put(
    dir,
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        target: "ES2023",
        module: "ESNext",
        moduleResolution: "Bundler",
        strict: true,
        noEmit: true,
        allowImportingTsExtensions: true,
        types: ["node"],
      },
      include: ["src"],
    }),
  );
  put(dir, "web-tops.yaml", CONFIG);
  put(dir, "vitest.config.ts", 'export default { test: { include: ["src/**/*.test.ts"] } };\n');
  git(dir, ["init", "-q", "-b", "main"]);
  put(dir, "README.md", "base\n");
  git(dir, ["add", "README.md"]);
  git(dir, ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "base"]);
  git(dir, ["branch", "origin/main"]);
  for (const [file, text] of Object.entries(files)) put(dir, file, text);
  git(dir, ["add", "-A"]);
  git(dir, ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "head"]);
  return dir;
}

/** One gate run in the project, as the workflow runs it, and what it printed. */
function runGate(dir: string, args: readonly string[]): { status: number | null; said: string } {
  const result = spawnSync(
    "bun",
    [join(root, "src/cli/main.ts"), "gate", "--max-tier", "1", ...args],
    { cwd: dir, encoding: "utf8" },
  );
  return { status: result.status, said: `${result.stdout}${result.stderr}` };
}

const field = (value: unknown, key: string): unknown => Reflect.get(Object(value), key);

/** The mutation layer's entry of the report the last run wrote. */
function mutationOf(dir: string): unknown {
  const report: unknown = JSON.parse(readFileSync(join(dir, ".web-tops/report.json"), "utf8"));
  const layers = field(report, "layers");
  const list: readonly unknown[] = Array.isArray(layers) ? layers : [];
  return list.find((layer) => field(layer, "id") === "mutation");
}

/** The rules of the mutation layer's findings, in the order they are listed. */
function rulesOf(dir: string): string[] {
  const findings = field(mutationOf(dir), "findings");
  const list: readonly unknown[] = Array.isArray(findings) ? findings : [];
  return list.map((one) => String(field(one, "rule")));
}

const partialOf = (dir: string): string =>
  join(dir, ".web-tops", "out", "mutation", "partial.json");

const findingsOf = (dir: string): readonly unknown[] => {
  const findings = field(mutationOf(dir), "findings");
  return Array.isArray(findings) ? findings : [];
};

const mutationMetricsOf = (dir: string): unknown =>
  field(field(mutationOf(dir), "metrics"), "mutation");

const keyOf = (value: unknown): string =>
  JSON.stringify([
    field(value, "file"),
    field(value, "function"),
    field(value, "mutator"),
    field(value, "original"),
    field(value, "replacement"),
    field(value, "occurrence"),
  ]);

const survivorKeysOf = (dir: string, file: string): string[] =>
  findingsOf(dir)
    .filter((one) => field(one, "rule") === "no-coverage" && field(one, "file") === file)
    .map((one) => keyOf(field(one, "survivor")))
    .sort();

const partialSurvivorKeysOf = (partial: unknown, file: string): string[] => {
  const rows = field(partial, "survivors");
  const list: readonly unknown[] = Array.isArray(rows) ? rows : [];
  return list
    .filter((row) => field(row, "file") === file)
    .map((row) => keyOf(field(row, "key")))
    .sort();
};

/** What the mutation layer's retry finding says, or "" when it made none. */
function retryOf(dir: string): string {
  const findings = field(mutationOf(dir), "findings");
  const list: readonly unknown[] = Array.isArray(findings) ? findings : [];
  const retry = list.find((one) => field(one, "rule") === "dry-run-retry");
  return retry === undefined ? "" : String(field(retry, "message"));
}

interface Joins {
  /** The shard's mutation partials, as `--join` reads them. */
  readonly mutation: string;
  /** The shard's test partial and blob, as `--join-tests` reads them. */
  readonly tests: string;
}

/** Copies a shard's test partial and blob where `--join-tests` reads them. */
function collectTests(dir: string, joins: Joins, shard: number): void {
  const written = join(dir, ".web-tops", "out", "tests", "shard");
  const tests = join(joins.tests, String(shard));
  mkdirSync(tests, { recursive: true });
  for (const name of readdirSync(written)) {
    copyFileSync(join(written, name), join(tests, name));
  }
}

/** Copies what a shard wrote where the joins find it: one folder per shard, as the workflow uploads them. */
function collect(dir: string, joins: Joins, shard: number): void {
  const mutation = join(joins.mutation, String(shard));
  mkdirSync(mutation, { recursive: true });
  copyFileSync(partialOf(dir), join(mutation, "partial.json"));
  collectTests(dir, joins, shard);
}

const readJson = (path: string): unknown => {
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  return value;
};

function expectFirstShard(partial: unknown): void {
  expect(partial).toMatchObject({
    shard: 1,
    shards: 4,
    shardEntries: ["src/empty.ts"],
    dryRunRetry: "related-false",
    vacuous: true,
    counts: { killed: 0, timeout: 0, survived: 0, no_coverage: 0 },
  });
  expect(partial).toMatchObject({ time: { budget_ms: 10 * 60 * 1000 } });
}

function expectEmptyShard(partial: unknown): void {
  expect(partial).toMatchObject({ shardEntries: [], vacuous: true });
  expect(partial).not.toHaveProperty("dryRunRetry");
}

/** Inside a Stryker worker this would start a second gate and a second Stryker over a copy of the sandbox. */
const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;

describe.skipIf(insideStryker)("RW16 a slice with 0 mutants and no related tests", () => {
  it(
    "is vacuous unsharded and through four shards and the join, and its partial says the dry run was run again",
    () => {
      const dir = tree({ "src/empty.ts": zeroMutant(1600), "src/still.test.ts": STILL });
      const unsharded = runGate(dir, []);
      expect(unsharded.status, unsharded.said).toBe(0);
      expect(field(mutationOf(dir), "verdict")).toBe("vacuous");
      expect(rulesOf(dir)).toContain("dry-run-retry");

      const joins: Joins = { mutation: join(dir, "join"), tests: join(dir, "join-tests") };
      for (let index = 1; index <= 4; index += 1) {
        const shard = runGate(dir, ["--shard", `${String(index)}/4`]);
        expect(shard.status, shard.said).toBe(0);
        const partial = readJson(partialOf(dir));
        if (index === 1) {
          expectFirstShard(partial);
        } else {
          expectEmptyShard(partial);
        }
        collect(dir, joins, index);
      }

      const joined = runGate(dir, ["--join", joins.mutation, "--join-tests", joins.tests]);
      expect(joined.status, joined.said).toBe(0);
      expect(field(mutationOf(dir), "verdict")).toBe("vacuous");
      expect(retryOf(dir)).toContain("shard 1/4");
      expect(retryOf(dir)).toContain("vitest.related=false");
    },
    REAL_TOOL_TIMEOUT * 10,
  );
});

const TESTED_SOURCE = "export const add = (a: number, b: number): number => a + b;\n";
const TESTED_TEST = `${[
  'import { expect, it } from "vitest";',
  'import { add } from "./tested.ts";',
  'it("adds", () => { expect(add(1, 2)).toBe(3); expect(add(-1, -2)).toBe(-3); });',
].join("\n")}\n`;

describe.skipIf(insideStryker)("RW16 a slice that holds mutants and no related tests", () => {
  it(
    "keeps true NoCoverage parity between unsharded and two shards plus the join through the sentinel retry",
    () => {
      const dir = tree({
        "src/tested.ts": TESTED_SOURCE,
        "src/tested.test.ts": TESTED_TEST,
        "src/untested.ts": mutants(3),
      });
      const unsharded = runGate(dir, []);
      expect(unsharded.status, unsharded.said).toBe(1);
      expect(field(mutationOf(dir), "verdict")).toBe("fail");
      const unshardedMetrics = mutationMetricsOf(dir);
      const unshardedKeys = survivorKeysOf(dir, "src/untested.ts");
      expect(unshardedKeys.length).toBeGreaterThan(0);
      expect(rulesOf(dir)).not.toContain("survived");
      expect(rulesOf(dir)).not.toContain("dry-run-retry");
      expect(field(unshardedMetrics, "no_coverage")).toBe(unshardedKeys.length);
      expect(field(unshardedMetrics, "survived")).toBe(0);

      const joins: Joins = { mutation: join(dir, "join"), tests: join(dir, "join-tests") };
      const partials: unknown[] = [];
      for (const index of [1, 2]) {
        const shard = runGate(dir, ["--shard", `${String(index)}/2`]);
        expect(shard.status, shard.said).toBe(0);
        const partial = readJson(partialOf(dir));
        partials.push(partial);
        collect(dir, joins, index);
      }
      const retried = partials.filter((one) => field(one, "dryRunRetry") === "sentinel");
      expect(retried).toHaveLength(1);
      expect(field(retried[0], "shardEntries")).toEqual(["src/untested.ts"]);
      expect(field(retried[0], "counts")).toMatchObject({
        killed: 0,
        survived: 0,
        no_coverage: unshardedKeys.length,
      });
      const untestedPartial = partials.find(
        (one) => field(one, "shard") === field(retried[0], "shard"),
      );
      expect(partialSurvivorKeysOf(untestedPartial, "src/untested.ts")).toEqual(unshardedKeys);
      const testedPartial = partials.find(
        (one) => field(one, "shard") !== field(retried[0], "shard"),
      );
      expect(field(testedPartial, "dryRunRetry")).toBeUndefined();
      expect(field(testedPartial, "survivors")).toEqual([]);

      const joined = runGate(dir, ["--join", joins.mutation, "--join-tests", joins.tests]);
      expect(joined.status, joined.said).toBe(1);
      expect(joined.status, joined.said).toBe(1);
      expect(field(mutationOf(dir), "verdict")).toBe("fail");
      expect(mutationMetricsOf(dir)).toEqual(unshardedMetrics);
      expect(survivorKeysOf(dir, "src/untested.ts")).toEqual(unshardedKeys);
      expect(rulesOf(dir)).not.toContain("survived");
      expect(rulesOf(dir)).toContain("dry-run-retry");
      expect(field(mutationOf(dir), "metrics")).toMatchObject({
        mutation: { no_coverage: unshardedKeys.length, survived: 0 },
      });
      expect(retryOf(dir)).toContain("one-test sentinel config");
      const retries = findingsOf(dir).filter((one) => field(one, "rule") === "dry-run-retry");
      expect(retries).toHaveLength(1);
    },
    REAL_TOOL_TIMEOUT * 8,
  );
});

describe.skipIf(insideStryker)("RW16 another failure at the dry run", () => {
  it(
    "stays red and is not retried when a related test fails",
    () => {
      const dir = tree({
        "src/thing.ts": "export const add = (a: number, b: number): number => a + b;\n",
        "src/thing.test.ts":
          'import { expect, it } from "vitest";\nimport { add } from "./thing.ts";\nit("adds", () => { expect(add(1, 2)).toBe(process.env["STRYKER_MUTATOR_WORKER"] === undefined ? 3 : 4); });\n',
      });
      const shard = runGate(dir, ["--shard", "1/1"]);
      expect(shard.status, shard.said).toBe(1);
      expect(field(mutationOf(dir), "verdict")).toBe("fail");
      expect(rulesOf(dir)).not.toContain("dry-run-retry");
      expect(existsSync(partialOf(dir))).toBe(false);
    },
    REAL_TOOL_TIMEOUT * 4,
  );
});

describe.skipIf(insideStryker)("RW16 the retry itself fails", () => {
  it(
    "stays red, still says it ran the dry run again, and writes no partial",
    () => {
      const dir = tree({ "src/empty.ts": zeroMutant(40), "src/fails.test.ts": FAILS });
      const shard = runGate(dir, ["--shard", "1/1"]);
      expect(shard.status, shard.said).toBe(1);
      expect(field(mutationOf(dir), "verdict")).toBe("fail");
      expect(rulesOf(dir)).toContain("dry-run-retry");
      expect(existsSync(partialOf(dir))).toBe(false);
    },
    REAL_TOOL_TIMEOUT * 4,
  );
});
