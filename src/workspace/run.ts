import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { GateConfig, RunDescription, ShardSpec, WorkspaceInstall } from "../gate/types.ts";
import type { ExecResult } from "../gate/types.ts";
import type { RanReport } from "../gate/runner.ts";
import { describeRun } from "../gate/run-info.ts";
import { writeReport } from "../report/write.ts";
import { installReason, synthReport, writeWorkspaceInstall } from "./install.ts";
import { runMembers, type WorkspaceRunInput } from "./member-run.ts";
import { rollupWorkspace, workspaceBase } from "./rollup-summary.ts";
import {
  memberSetHash,
  readShardReports,
  shardMembers,
  workspaceRunBlock,
  writeShardPartial,
  type WorkspaceShardPartial,
} from "./shard.ts";
import type { WorkspaceRoot } from "./types.ts";

export interface WorkspaceRunRequest extends WorkspaceRunInput {
  readonly root: WorkspaceRoot;
  readonly rootConfig: GateConfig;
  readonly reportPath?: string;
  readonly describeRoot?: () => Promise<RunDescription>;
}

export interface WorkspaceRunResult {
  readonly report: RanReport;
  readonly exitCode: 0 | 1 | 2;
  readonly problems: readonly string[];
  readonly partial?: WorkspaceShardPartial;
}

function rootReportPath(input: WorkspaceRunRequest): string {
  const given = input.reportPath;
  return given === undefined ? resolve(input.root.dir, input.rootConfig.reportPath) : given;
}

function rootDescribe(input: WorkspaceRunRequest): Promise<RunDescription> {
  return input.describeRoot === undefined
    ? describeRun({ cwd: input.root.dir, env: input.env, exec: input.exec, used: [] })
    : input.describeRoot();
}

function finish(
  input: WorkspaceRunRequest,
  reports: readonly RanReport[],
  run: RunDescription,
): WorkspaceRunResult {
  const report = rollupWorkspace({
    root: input.root,
    members: input.members,
    reports,
    options: input.options,
    run,
    ...(input.problems === undefined ? {} : { problems: input.problems }),
  });
  writeReport(rootReportPath(input), report);
  return { report, exitCode: report.exit_code === 0 ? 0 : 1, problems: [] };
}

function syntheticReports(
  input: WorkspaceRunRequest,
  members: WorkspaceRunInput["members"],
  result: ExecResult,
): RanReport[] {
  const reason = installReason(result);
  return members.map((member) => {
    const report = synthReport(member, reason, input.options);
    writeReport(member.reportPath, report);
    return report;
  });
}

async function installFailed(
  input: WorkspaceRunRequest,
  result: ExecResult,
): Promise<WorkspaceRunResult> {
  return finish(input, syntheticReports(input, input.members, result), await rootDescribe(input));
}

async function rootLockfileTracked(input: WorkspaceRunRequest): Promise<boolean> {
  if (!existsSync(join(input.root.dir, "bun.lock"))) return false;
  const listed = await input.exec("git", ["ls-files", "--error-unmatch", "--", "bun.lock"], {
    cwd: input.root.dir,
    env: input.env,
  });
  return listed.code === 0;
}

function rootInstall(input: WorkspaceRunRequest): Promise<ExecResult> {
  return input.exec("bun", ["install", "--frozen-lockfile"], {
    cwd: input.root.dir,
    env: input.env,
  });
}

async function runWorkspaceWhole(input: WorkspaceRunRequest): Promise<WorkspaceRunResult> {
  const installed = await rootInstall(input);
  const installPath = writeWorkspaceInstall(input.root.dir, installed.code);
  if (installed.code !== 0) return installFailed(input, installed);
  const workspaceInstall: WorkspaceInstall = {
    installPath,
    lockfileTracked: await rootLockfileTracked(input),
  };
  const reports = await runMembers({ ...input, workspaceInstall });
  return finish(input, reports, await rootDescribe(input));
}

function shardExit(installed: ExecResult, reports: readonly RanReport[]): 0 | 1 {
  return installed.code !== 0 || reports.some((report) => report.exit_code !== 0) ? 1 : 0;
}

function shardPartial(
  input: WorkspaceRunRequest,
  spec: ShardSpec,
  members: WorkspaceRunInput["members"],
  reports: readonly RanReport[],
  run: RunDescription,
): WorkspaceShardPartial {
  return {
    version: 1,
    shard: spec.index,
    shards: spec.count,
    changed: false,
    base: workspaceBase(input.options, input.root),
    max_tier: input.options.maxTier,
    only: input.options.only ?? null,
    memberSetHash: memberSetHash(input.members),
    assigned: members.map((member) => member.root),
    run: workspaceRunBlock(run),
    members: reports,
  };
}

async function runWorkspaceShard(
  input: WorkspaceRunRequest,
  spec: ShardSpec,
): Promise<WorkspaceRunResult> {
  const installed = await rootInstall(input);
  const installPath = writeWorkspaceInstall(input.root.dir, installed.code);
  const members = shardMembers(input.members, spec);
  const run = await rootDescribe(input);
  const reports =
    installed.code === 0
      ? await runMembers({
          ...input,
          members,
          workspaceInstall: {
            installPath,
            lockfileTracked: await rootLockfileTracked(input),
          },
        })
      : syntheticReports(input, members, installed);
  const partial = shardPartial(input, spec, members, reports, run);
  writeShardPartial(input.root.dir, partial);
  const report = rollupWorkspace({
    root: input.root,
    members,
    reports,
    options: input.options,
    run,
  });
  return { report, exitCode: shardExit(installed, reports), partial, problems: [] };
}

function failedJoinReport(
  input: WorkspaceRunRequest,
  problems: readonly string[],
  run: RunDescription,
): RanReport {
  const reason = problems.join();
  const reports = input.members.map((member) => synthReport(member, reason, input.options));
  return rollupWorkspace({
    root: input.root,
    members: input.members,
    reports,
    options: input.options,
    run,
    problems: problems.map((message) => ({ path: "/join", message })),
  });
}

async function runWorkspaceJoin(
  input: WorkspaceRunRequest,
  joinDir: string,
): Promise<WorkspaceRunResult> {
  const run = await rootDescribe(input);
  const checked = readShardReports({
    joinDir,
    members: input.members,
    options: input.options,
    base: workspaceBase(input.options, input.root),
    run: workspaceRunBlock(run),
  });
  if (!checked.ok) {
    return {
      report: failedJoinReport(input, checked.problems, run),
      exitCode: 2,
      problems: checked.problems,
    };
  }
  const report = rollupWorkspace({
    root: input.root,
    members: input.members,
    reports: checked.value,
    options: input.options,
    run,
  });
  writeReport(rootReportPath(input), report);
  return { report, exitCode: report.exit_code === 0 ? 0 : 1, problems: [] };
}

/** Runs the workspace-root conductor: unsharded, one shard, or a join of shard partials. */
export async function runWorkspaceGate(input: WorkspaceRunRequest): Promise<WorkspaceRunResult> {
  if (input.options.join !== undefined) return runWorkspaceJoin(input, input.options.join);
  if (input.options.shard !== undefined) return runWorkspaceShard(input, input.options.shard);
  return runWorkspaceWhole(input);
}
