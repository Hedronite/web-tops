import { resolve } from "node:path";
import type { GateConfig, RunDescription } from "../gate/types.ts";
import type { ExecResult } from "../gate/types.ts";
import type { RanReport } from "../gate/runner.ts";
import { describeRun } from "../gate/run-info.ts";
import { writeReport } from "../report/write.ts";
import { installReason, synthReport } from "./install.ts";
import { runMembers, type WorkspaceRunInput } from "./member-run.ts";
import { rollupWorkspace } from "./rollup-summary.ts";
import type { WorkspaceRoot } from "./types.ts";

export interface WorkspaceRunRequest extends WorkspaceRunInput {
  readonly root: WorkspaceRoot;
  readonly rootConfig: GateConfig;
  readonly reportPath?: string;
  readonly describeRoot?: () => Promise<RunDescription>;
}

export interface WorkspaceRunResult {
  readonly report: RanReport;
  readonly exitCode: 0 | 1;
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
  return { report, exitCode: report.exit_code === 0 ? 0 : 1 };
}

async function installFailed(
  input: WorkspaceRunRequest,
  result: ExecResult,
): Promise<WorkspaceRunResult> {
  const reason = installReason(result);
  const reports = input.members.map((member) => {
    const report = synthReport(member, reason, input.options);
    writeReport(member.reportPath, report);
    return report;
  });
  return finish(input, reports, await rootDescribe(input));
}

/** Runs one root install, then each member's gate in-process and rolls the reports into one aggregate. */
export async function runWorkspaceGate(input: WorkspaceRunRequest): Promise<WorkspaceRunResult> {
  const installed = await input.exec("bun", ["install", "--frozen-lockfile"], {
    cwd: input.root.dir,
    env: input.env,
  });
  if (installed.code !== 0) return installFailed(input, installed);
  const reports = await runMembers(input);
  return finish(input, reports, await rootDescribe(input));
}
