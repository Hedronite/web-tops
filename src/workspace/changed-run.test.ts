import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { validateReport, type GateReport, type MemberSummary } from "../config/report.ts";
import { realExec } from "../gate/exec.ts";
import type { Exec, ExecResult, GateConfig, GateOptions } from "../gate/types.ts";
import { runWorkspaceGate, type WorkspaceRunRequest } from "./run.ts";
import { conductorFixture, type ConductorFixture } from "./test-support-e2e-conductor.ts";
import { cleanupTemp, type MemberSpec } from "./test-support-e2e.ts";
import { fakeLayers, type E2eBehavior } from "./test-support-e2e-layers.ts";

afterAll(cleanupTemp);

const A: MemberSpec = {
  dir: "packages/a",
  packageName: "@demo/a",
  cls: "ts-library",
  enforce: "hard",
};
const B: MemberSpec = {
  dir: "packages/b",
  packageName: "@demo/b",
  cls: "ts-library",
  enforce: "hard",
};
const C: MemberSpec = {
  dir: "packages/c",
  packageName: "@demo/c",
  cls: "ts-library",
  enforce: "hard",
};

const OPTIONS: GateOptions = {
  maxTier: 1,
  keepGoing: false,
  json: false,
  dryRun: false,
  all: false,
};

const REPLIES: ReadonlyMap<string, ExecResult> = new Map([
  ["bun install", { code: 0, stdout: "installed\n", stderr: "" }],
  ["bun --version", { code: 0, stdout: "1.4.4\n", stderr: "" }],
  ["node --version", { code: 0, stdout: "v24.15.0\n", stderr: "" }],
]);

function fakeExec(): Exec {
  return (command, args, options) => {
    if (command === "git") return realExec(command, args, options);
    const reply = REPLIES.get(`${command} ${String(args[0])}`);
    return Promise.resolve(reply ?? { code: 0, stdout: "", stderr: "" });
  };
}

function put(dir: string, path: string, text: string): void {
  const target = join(dir, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
}

function git(cwd: string, args: readonly string[]): void {
  const result = spawnSync(
    "git",
    [
      "-c",
      "user.name=VirtualMachinist",
      "-c",
      "user.email=252028890+VirtualMachinist@users.noreply.github.com",
      ...args,
    ],
    { cwd, encoding: "utf8" },
  );
  if (result.status !== 0) throw new Error(result.stderr);
}

function fixtureOf(changeA: boolean): {
  readonly fixture: ConductorFixture;
  readonly base: string;
} {
  const fixture = conductorFixture({ form: "array", members: [A, B, C] });
  put(fixture.dir, ".gitignore", ".web-tops/\n");
  const bPackage = join(fixture.dir, "packages", "b", "package.json");
  const parsed: unknown = JSON.parse(readFileSync(bPackage, "utf8"));
  if (typeof parsed !== "object" || parsed === null) throw new Error("fixture package");
  writeFileSync(
    bPackage,
    JSON.stringify({ ...parsed, dependencies: { "@demo/a": "workspace:*" } }),
  );
  git(fixture.dir, ["add", "."]);
  git(fixture.dir, ["commit", "-qm", "base"]);
  const base = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: fixture.dir,
    encoding: "utf8",
  }).stdout.trim();
  if (changeA) {
    put(fixture.dir, "packages/a/src/index.ts", "export const value = 2;\n");
    git(fixture.dir, ["add", "."]);
    git(fixture.dir, ["commit", "-qm", "change a"]);
  }
  return { fixture, base };
}

function request(
  fixture: ConductorFixture,
  options: GateOptions,
  behavior: E2eBehavior = {},
): WorkspaceRunRequest {
  return {
    root: fixture.root,
    members: fixture.members,
    rootConfig: fixture.rootConfig,
    options,
    env: { ...process.env, WEBTOPS_GATE_ROOTS: fixture.dir },
    exec: fakeExec(),
    now: () => 1_700_000_000_000,
    layers: (config: GateConfig) => fakeLayers(config, behavior),
  };
}

function membersOf(report: GateReport): readonly MemberSummary[] {
  if (report.members === undefined) throw new Error("missing members");
  return report.members;
}

function skippedMap(report: GateReport): readonly (readonly [string, boolean])[] {
  return membersOf(report).map((member) => [member.root, member.skipped === true] as const);
}

describe("G2c workspace --changed conductor in-process", () => {
  it("writes skipped and active reports, and validates the aggregate", async () => {
    const { fixture, base } = fixtureOf(true);
    const result = await runWorkspaceGate(
      request(fixture, { ...OPTIONS, changed: true, base }, { annotate: true }),
    );
    expect(result.exitCode).toBe(0);
    expect(result.problems).toEqual([]);
    expect(validateReport(result.report)).toMatchObject({ ok: true });
    expect(skippedMap(result.report)).toEqual([
      ["packages/a", false],
      ["packages/b", false],
      ["packages/c", true],
    ]);
    const skipped = membersOf(result.report).find((member) => member.root === "packages/c");
    expect(skipped?.skip_reason).toBe(`no files changed since ${base}`);
    const skippedReport: unknown = JSON.parse(
      readFileSync(join(fixture.dir, "packages", "c", ".web-tops", "report.json"), "utf8"),
    );
    expect(validateReport(skippedReport)).toMatchObject({ ok: true });
  });

  it("skips every member when nothing changed since the base", async () => {
    const { fixture, base } = fixtureOf(false);
    const result = await runWorkspaceGate(request(fixture, { ...OPTIONS, changed: true, base }));
    expect(result.exitCode).toBe(0);
    expect(validateReport(result.report)).toMatchObject({ ok: true });
    expect(skippedMap(result.report)).toEqual([
      ["packages/a", true],
      ["packages/b", true],
      ["packages/c", true],
    ]);
  });

  it("runs changed shards and joins them to match the unsharded aggregate", async () => {
    const { fixture, base } = fixtureOf(true);
    const options = { ...OPTIONS, changed: true, base };
    const whole = await runWorkspaceGate(request(fixture, options));
    expect(whole.exitCode).toBe(0);
    rmSync(join(fixture.dir, ".web-tops", "report.json"), { force: true });
    const first = await runWorkspaceGate(
      request(fixture, { ...options, shard: { index: 1, count: 2 } }),
    );
    expect(first.exitCode).toBe(0);
    expect(first.problems).toEqual([]);
    expect(first.partial?.changed).toBe(true);
    const second = await runWorkspaceGate(
      request(fixture, { ...options, shard: { index: 2, count: 2 } }),
    );
    expect(second.exitCode).toBe(0);
    expect(second.problems).toEqual([]);
    expect(existsSync(join(fixture.dir, ".web-tops", "report.json"))).toBe(false);
    const joined = await runWorkspaceGate(
      request(fixture, {
        ...options,
        join: join(fixture.dir, ".web-tops", "out", "workspace"),
      }),
    );
    expect(joined.exitCode).toBe(0);
    expect(joined.problems).toEqual([]);
    expect(existsSync(join(fixture.dir, ".web-tops", "report.json"))).toBe(true);
    expect(joined.report).toEqual(whole.report);
  });

  it("fails closed with exit 2 for changed failures in whole and shard runs", async () => {
    const { fixture } = fixtureOf(false);
    const missing = await runWorkspaceGate(
      request(fixture, { ...OPTIONS, changed: true, base: "origin/no-such" }),
    );
    expect(missing.exitCode).toBe(2);
    expect(missing.problems).toEqual(["the base origin/no-such does not exist in this checkout"]);
    expect(missing.report.problems).toEqual([
      { path: "/changed", message: "the base origin/no-such does not exist in this checkout" },
    ]);
    expect(existsSync(join(fixture.dir, ".web-tops", "report.json"))).toBe(false);
    const shardMissing = await runWorkspaceGate(
      request(fixture, {
        ...OPTIONS,
        changed: true,
        base: "origin/no-such",
        shard: { index: 1, count: 2 },
      }),
    );
    expect(shardMissing.exitCode).toBe(2);
    expect(shardMissing.report.problems).toEqual([
      { path: "/changed", message: "the base origin/no-such does not exist in this checkout" },
    ]);
    expect(shardMissing.partial).toBeUndefined();
    expect(existsSync(join(fixture.dir, ".web-tops", "out", "workspace", "shard-1.json"))).toBe(
      false,
    );
  });
});
