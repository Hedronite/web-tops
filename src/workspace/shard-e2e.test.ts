import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { GateConfig, GateOptions, Exec } from "../gate/types.ts";
import type { RanReport } from "../gate/runner.ts";
import type { MemberSummary } from "../config/report.ts";
import { conductorFixture, type ConductorFixture } from "./test-support-e2e-conductor.ts";
import { recordingExec } from "./test-support-e2e-exec.ts";
import { fakeLayers, type E2eBehavior } from "./test-support-e2e-layers.ts";
import { cleanupTemp, type MemberSpec } from "./test-support-e2e.ts";
import { runWorkspaceGate } from "./run.ts";
import { memberSetHash, type WorkspaceShardPartial } from "./shard.ts";
import type { WorkspaceRunResult } from "./run.ts";

afterEach(cleanupTemp);

const LIB_MEMBER: MemberSpec = {
  dir: "packages/a",
  packageName: "@demo/a",
  cls: "ts-library",
  enforce: "hard",
};

const CLI_MEMBER: MemberSpec = {
  dir: "packages/b",
  packageName: "@demo/b",
  cls: "cli",
  enforce: "hard",
};

const OPTIONS: GateOptions = {
  maxTier: 1,
  keepGoing: false,
  json: false,
  dryRun: false,
  all: false,
};

function request(
  fixture: ConductorFixture,
  exec: Exec,
  options: GateOptions,
  behavior: E2eBehavior = {},
) {
  return {
    root: fixture.root,
    members: fixture.members,
    rootConfig: fixture.rootConfig,
    options,
    env: { ...process.env, WEBTOPS_GATE_ROOTS: fixture.dir },
    exec,
    now: () => 1_700_000_000_000,
    layers: (config: GateConfig) => fakeLayers(config, behavior),
  };
}

function normalized(report: RanReport): unknown {
  const parsed: unknown = JSON.parse(
    JSON.stringify(report, (key, value: unknown) => (key === "duration_ms" ? 0 : value)),
  );
  return parsed;
}

function shardDir(fixture: ConductorFixture): string {
  return join(fixture.dir, ".web-tops", "out", "workspace");
}

function rootReport(fixture: ConductorFixture): string {
  return join(fixture.dir, ".web-tops", "report.json");
}

function partialOf(result: WorkspaceRunResult): WorkspaceShardPartial {
  if (result.partial === undefined) throw new Error("missing shard partial");
  return result.partial;
}

function membersOf(report: RanReport): readonly MemberSummary[] {
  if (report.members === undefined) throw new Error("missing workspace members");
  return report.members;
}

describe("G2b workspace shard and join multi-package E2E", () => {
  it("matches the unsharded aggregate report modulo timings", async () => {
    const fixture = conductorFixture({ form: "array", members: [LIB_MEMBER, CLI_MEMBER] });
    const { exec } = recordingExec();
    const behavior = { annotate: true, crapNew: true };
    const whole = await runWorkspaceGate(request(fixture, exec, OPTIONS, behavior));
    expect(whole.exitCode).toBe(0);
    expect(whole.problems).toEqual([]);
    expect(existsSync(rootReport(fixture))).toBe(true);
    const expected = normalized(whole.report);
    rmSync(rootReport(fixture));

    const first = await runWorkspaceGate(
      request(fixture, exec, { ...OPTIONS, shard: { index: 1, count: 2 } }, behavior),
    );
    expect(first.exitCode).toBe(0);
    expect(first.problems).toEqual([]);
    expect(existsSync(rootReport(fixture))).toBe(false);
    expect(first.partial).toMatchObject({
      version: 1,
      shard: 1,
      shards: 2,
      changed: false,
      base: "origin/main",
      max_tier: 1,
      only: null,
      assigned: ["packages/a"],
    });
    expect(first.partial?.memberSetHash).toBe(memberSetHash(fixture.members));
    expect(first.partial?.members).toHaveLength(1);
    expect(first.partial?.run).toEqual({
      sha: "a".repeat(40),
      bun: "1.4.4",
      node: "24.15.0",
      tools: {},
      seed: null,
    });
    expect(JSON.parse(readFileSync(join(shardDir(fixture), "shard-1.json"), "utf8"))).toEqual(
      JSON.parse(JSON.stringify(first.partial)),
    );

    const second = await runWorkspaceGate(
      request(fixture, exec, { ...OPTIONS, shard: { index: 2, count: 2 } }, behavior),
    );
    expect(second.exitCode).toBe(0);
    expect(second.problems).toEqual([]);
    expect(partialOf(second).assigned).toEqual(["packages/b"]);

    const joined = await runWorkspaceGate(
      request(fixture, exec, { ...OPTIONS, join: shardDir(fixture) }, behavior),
    );
    expect(joined.exitCode).toBe(0);
    expect(joined.problems).toEqual([]);
    expect(joined.report.passed).toBe(true);
    expect(normalized(joined.report)).toEqual(expected);
    expect(existsSync(rootReport(fixture))).toBe(true);
  });

  it("fails closed with exit 2 when a shard is missing", async () => {
    const fixture = conductorFixture({ form: "array", members: [LIB_MEMBER, CLI_MEMBER] });
    const { exec } = recordingExec();
    const one = await runWorkspaceGate(
      request(fixture, exec, { ...OPTIONS, shard: { index: 1, count: 2 } }),
    );
    expect(one.exitCode).toBe(0);
    const joined = await runWorkspaceGate(
      request(fixture, exec, { ...OPTIONS, join: shardDir(fixture) }),
    );
    expect(joined.exitCode).toBe(2);
    expect(joined.problems).toEqual(["missing shard 2/2"]);
    expect(joined.report.problems).toEqual([{ path: "/join", message: "missing shard 2/2" }]);
    expect(joined.report.passed).toBe(false);
    expect(existsSync(rootReport(fixture))).toBe(false);
  });

  it("fails closed with exit 2 when a shard JSON is corrupt", async () => {
    const fixture = conductorFixture({ form: "array", members: [LIB_MEMBER, CLI_MEMBER] });
    const { exec } = recordingExec();
    await runWorkspaceGate(request(fixture, exec, { ...OPTIONS, shard: { index: 1, count: 2 } }));
    await runWorkspaceGate(request(fixture, exec, { ...OPTIONS, shard: { index: 2, count: 2 } }));
    const corrupt = join(shardDir(fixture), "shard-2.json");
    writeFileSync(corrupt, "not json");
    const joined = await runWorkspaceGate(
      request(fixture, exec, { ...OPTIONS, join: shardDir(fixture) }),
    );
    expect(joined.exitCode).toBe(2);
    expect(joined.problems).toEqual([`${corrupt} is not valid JSON`]);
    expect(joined.report.passed).toBe(false);
    expect(existsSync(rootReport(fixture))).toBe(false);
  });

  it("writes a failing member's shard partial and joins it with exit 1", async () => {
    const fixture = conductorFixture({ form: "array", members: [LIB_MEMBER, CLI_MEMBER] });
    const { exec } = recordingExec();
    const one = await runWorkspaceGate(
      request(fixture, exec, { ...OPTIONS, shard: { index: 1, count: 2 } }, { annotate: true }),
    );
    expect(one.exitCode).toBe(0);
    const two = await runWorkspaceGate(
      request(
        fixture,
        exec,
        { ...OPTIONS, shard: { index: 2, count: 2 } },
        { failPackage: "@demo/b" },
      ),
    );
    expect(two.exitCode).toBe(1);
    const secondPartial = partialOf(two);
    expect(secondPartial.members).toHaveLength(1);
    expect(secondPartial.members[0]?.exit_code).toBe(1);
    expect(existsSync(join(shardDir(fixture), "shard-2.json"))).toBe(true);
    const joined = await runWorkspaceGate(
      request(fixture, exec, { ...OPTIONS, join: shardDir(fixture) }),
    );
    expect(joined.exitCode).toBe(1);
    expect(joined.report.passed).toBe(false);
    expect(membersOf(joined.report).map((member) => [member.root, member.passed])).toEqual([
      ["packages/a", true],
      ["packages/b", false],
    ]);
    expect(existsSync(rootReport(fixture))).toBe(true);
  });

  it("exits 1 for one shard holding both a passing and a failing member", async () => {
    const fixture = conductorFixture({ form: "array", members: [LIB_MEMBER, CLI_MEMBER] });
    const { exec } = recordingExec();
    const result = await runWorkspaceGate(
      request(
        fixture,
        exec,
        { ...OPTIONS, shard: { index: 1, count: 1 } },
        { failPackage: "@demo/b" },
      ),
    );
    expect(result.exitCode).toBe(1);
    expect(partialOf(result).members.map((report) => report.exit_code)).toEqual([0, 1]);
  });

  it("exits 1 when root install fails for an empty shard", async () => {
    const fixture = conductorFixture({ form: "array", members: [LIB_MEMBER, CLI_MEMBER] });
    const { exec: baseExec } = recordingExec();
    const failing: Exec = (command, args, options) =>
      command === "bun" && args[0] === "install"
        ? Promise.resolve({ code: 1, stdout: "", stderr: "offline" })
        : baseExec(command, args, options);
    const result = await runWorkspaceGate(
      request(fixture, failing, { ...OPTIONS, shard: { index: 6, count: 6 } }),
    );
    expect(result.exitCode).toBe(1);
    expect(partialOf(result).members).toEqual([]);
  });

  it("writes a shard partial with synthetic failing member reports when root install fails", async () => {
    const fixture = conductorFixture({ form: "array", members: [LIB_MEMBER, CLI_MEMBER] });
    const { exec: baseExec } = recordingExec();
    const failing: Exec = (command, args, options) =>
      command === "bun" && args[0] === "install"
        ? Promise.resolve({ code: 1, stdout: "", stderr: "offline" })
        : baseExec(command, args, options);
    const result = await runWorkspaceGate(
      request(fixture, failing, { ...OPTIONS, shard: { index: 1, count: 2 } }),
    );
    expect(result.exitCode).toBe(1);
    const failedPartial = partialOf(result);
    expect(failedPartial.members).toHaveLength(1);
    expect(failedPartial.members[0]?.exit_code).toBe(1);
    expect(failedPartial.members[0]?.layers[0]?.findings[0]).toMatchObject({
      rule: "install-failed",
      message: "bun install --frozen-lockfile failed: exit 1: offline",
    });
    expect(existsSync(join(shardDir(fixture), "shard-1.json"))).toBe(true);
    expect(existsSync(rootReport(fixture))).toBe(false);
  });
});
