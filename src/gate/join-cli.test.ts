import { PROTOCOL } from "../config/protocol.ts";
import { execFileSync, spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { REAL_TOOL_TIMEOUT } from "./test-support-timeouts.ts";
import { hashEntries } from "../layers/mutation/shard.ts";

const root = resolve(import.meta.dirname, "../..");
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function put(dir: string, file: string, text: string): void {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
}

function git(dir: string, args: readonly string[]): void {
  execFileSync("git", [...args], {
    cwd: dir,
    timeout: REAL_TOOL_TIMEOUT,
    stdio: "ignore",
  });
}

function repo(yaml: string): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-join-cli-"));
  dirs.push(dir);
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  put(dir, ".gitignore", "node_modules\n.web-tops\n");
  put(dir, "web-tops.yaml", yaml);
  // A private package publishes nothing, so build output has nothing to judge.
  put(dir, "package.json", '{ "name": "pkg", "private": true }\n');
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["add", "-A"]);
  git(dir, ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "base"]);
  git(dir, ["branch", "origin/main"]);
  return dir;
}

function runGate(cwd: string, args: readonly string[]): SpawnSyncReturns<string> {
  return spawnSync("bun", [join(root, "src/cli/main.ts"), "gate", ...args], {
    cwd,
    encoding: "utf8",
    timeout: REAL_TOOL_TIMEOUT,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function diag(res: SpawnSyncReturns<string>): string {
  const err = res.error ? `error=${res.error.message} ` : "";
  const sig = res.signal ? `signal=${res.signal} ` : "";
  return `${err}${sig}stderr=${res.stderr}\nstdout=${res.stdout}`;
}

const HEAD =
  [
    'protocol: "' + PROTOCOL + '"',
    'version: "0.1.0"',
    "package: pkg",
    "class: ts-library",
    // Every layer is judged at the join. These fixtures are about the mutation partials, so the other layers are
    // off, which hard refuses; ratchet with no baseline yet holds nothing and ends a run as hard does.
    "enforce: ratchet",
    "gates:",
    "  hygiene: { enabled: false, reason: fixture }",
    "  tests: { enabled: false, reason: fixture }",
    "  coverage: { enabled: false, reason: fixture }",
    "  crap: { enabled: false, reason: fixture }",
    "layers:",
    "  size_limit: { enabled: false, reason: fixture }",
    "laws: { enabled: false, reason: fixture }",
  ].join("\n") + "\n";

function writePartialFile(dir: string, shard: number, over: Record<string, unknown> = {}): void {
  const payload = {
    version: 1,
    shard,
    shards: 2,
    base: "abc123",
    entriesHash: hashEntries(["src/f1.ts:1-5", "src/f2.ts:1-5"]),
    entriesCount: 2,
    shardEntries: [`src/f${String(shard)}.ts:1-5`],
    counts: {
      killed: 3,
      timeout: 0,
      survived: 0,
      no_coverage: 0,
      runtime_error: 0,
      compile_error: 0,
      ignored: 0,
    },
    survivors: [],
    excluded: 0,
    unknown: [],
    timedOut: false,
    starved: false,
    vacuous: false,
    time: { stryker_ms: shard, budget_ms: 100 },
    ...over,
  };
  put(dir, "partial.json", JSON.stringify(payload));
}

const SURV_KEY = {
  file: "src/f2.ts",
  function: "src/f2.ts::fn",
  mutator: "ArithmeticOperator",
  original: "+",
  replacement: "-",
  occurrence: 1,
};

const LEDGER_YAML =
  [
    "version: 1",
    "survivors:",
    "  - file: src/f2.ts",
    "    function: src/f2.ts::fn",
    "    mutator: ArithmeticOperator",
    '    original: "+"',
    '    replacement: "-"',
    "    occurrence: 1",
    "    reason: equivalent",
    "    owner: qa",
  ].join("\n") + "\n";

const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;

describe.skipIf(insideStryker)("webtops gate --join <dir> CLI end-to-end", () => {
  it(
    "unifies partials under .web-tops/out/shards, writes report, and runs ledger once",
    () => {
      const dir = repo(HEAD);
      const shardsDir = join(dir, ".web-tops", "out", "shards");
      const time = { stryker_ms: 10, budget_ms: 100 };
      writePartialFile(join(shardsDir, "s1"), 1, { time });
      writePartialFile(join(shardsDir, "s2"), 2, {
        counts: {
          killed: 3,
          timeout: 0,
          survived: 1,
          no_coverage: 0,
          runtime_error: 0,
          compile_error: 0,
          ignored: 0,
        },
        survivors: [{ status: "Survived", file: "src/f2.ts", line: 2, key: SURV_KEY }],
      });

      const failRun = runGate(dir, ["--join", shardsDir, "--json"]);
      expect(failRun.status, diag(failRun)).toBe(1);
      const reportJson: unknown = JSON.parse(failRun.stdout);
      expect(reportJson).toMatchObject({ passed: false, exit_code: 1, enforced: true });
      // The report names Stryker's time of every shard.
      expect(failRun.stdout.replace(/\s+/gu, "")).toContain(
        '"shard_times":[{"shard":1,"stryker_ms":10,"budget_ms":100},{"shard":2,"stryker_ms":2,"budget_ms":100}]',
      );
      expect(readFileSync(join(dir, ".web-tops/report.json"), "utf8")).toContain(
        "ArithmeticOperator",
      );

      put(dir, ".web-tops/survivors.yaml", LEDGER_YAML);
      const passRun = runGate(dir, ["--join", ".web-tops/out/shards"]);
      expect(passRun.status, diag(passRun)).toBe(0);
      expect(passRun.stdout).toContain("gate passed");
    },
    REAL_TOOL_TIMEOUT * 3,
  );

  it(
    "passes a run with nothing to run, as a push to main is, with a vacuous row for every shard",
    () => {
      const dir = repo(HEAD);
      const nothing = {
        entriesHash: hashEntries([]),
        entriesCount: 0,
        shardEntries: [],
        counts: {
          killed: 0,
          timeout: 0,
          survived: 0,
          no_coverage: 0,
          runtime_error: 0,
          compile_error: 0,
          ignored: 0,
        },
        time: undefined,
        vacuous: true,
      };
      writePartialFile(join(dir, "shards", "s1"), 1, nothing);
      writePartialFile(join(dir, "shards", "s2"), 2, nothing);
      const done = runGate(dir, ["--join", "shards", "--json"]);
      expect(done.status, diag(done)).toBe(0);
      expect(done.stdout.replace(/\s+/gu, "")).toContain(
        '"shard_times":[{"shard":1,"vacuous":true},{"shard":2,"vacuous":true}]',
      );
    },
    REAL_TOOL_TIMEOUT * 2,
  );

  it(
    "fails closed on missing shard, propagates timeout not-evaluated, and refuses --join + --shard with exit 2",
    () => {
      const dir = repo(HEAD);
      writePartialFile(join(dir, "shards", "s1"), 1);
      const missing = runGate(dir, ["--join", "shards"]);
      expect(missing.status, diag(missing)).toBe(1);
      expect(missing.stdout).toContain("missing shard 2/2");

      writePartialFile(join(dir, "shards", "s2"), 2, { timedOut: true });
      const timed = runGate(dir, ["--join", "shards"]);
      expect(timed.status, diag(timed)).toBe(1);
      expect(timed.stdout).toContain("not-evaluated");

      const bad = runGate(dir, ["--join", "shards", "--shard", "1/2"]);
      expect(bad.status, diag(bad)).toBe(2);
      expect(bad.stderr, diag(bad)).toContain("--join and --shard cannot be used together");
    },
    REAL_TOOL_TIMEOUT * 4,
  );
});

describe("a joined tests directory read by one layer", () => {
  it("is not cleared by the run that reads it", () => {
    const dir = repo(HEAD);
    put(dir, ".web-tops/out/shard-tests/keep.txt", "sentinel");
    runGate(dir, [
      "--max-tier",
      "1",
      "--join-tests",
      ".web-tops/out/shard-tests",
      "--only",
      "coverage",
    ]);
    expect(readFileSync(join(dir, ".web-tops/out/shard-tests/keep.txt"), "utf8")).toBe("sentinel");
  });
});
