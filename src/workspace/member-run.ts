import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type {
  Exec,
  GateConfig,
  GateOptions,
  Layer,
  RunDescription,
  WorkspaceInstall,
} from "../gate/types.ts";
import { runGate, type RanReport } from "../gate/runner.ts";
import { describeRun, recordTools } from "../gate/run-info.ts";
import { writeReport } from "../report/write.ts";
import { INSTALL_REASON } from "./install.ts";
import type { WorkspaceMember } from "./types.ts";
import type { ReportProblem } from "./rollup-model.ts";

export interface WorkspaceRunInput {
  readonly members: readonly WorkspaceMember[];
  readonly options: GateOptions;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly exec: Exec;
  readonly now: () => number;
  readonly layers: (config: GateConfig) => readonly Layer[];
  readonly describeRoot?: () => Promise<RunDescription>;
  readonly problems?: readonly ReportProblem[];
  readonly workspaceInstall?: WorkspaceInstall;
  readonly workspaceRootDir?: string;
}

export function derivedConfig(member: WorkspaceMember, workspaceRootDir?: string): GateConfig {
  const config = member.gateConfig;
  const rootIgnore = workspaceRootDir === undefined ? {} : { workspaceRootDir };
  return {
    ...config,
    hygiene: {
      ...config.hygiene,
      ...rootIgnore,
      steps: { ...config.hygiene.steps, install: { enabled: false, reason: INSTALL_REASON } },
    },
  };
}

function memberOptions(root: GateOptions, member: WorkspaceMember): GateOptions {
  const base = root.base ?? member.gateConfig.base;
  return {
    maxTier: root.maxTier,
    keepGoing: root.keepGoing,
    json: root.json,
    dryRun: false,
    all: root.all,
    ...(root.only === undefined ? {} : { only: root.only }),
    ...(base === undefined ? {} : { base }),
  };
}

function prepareOut(memberDir: string): string {
  const outDir = join(memberDir, ".web-tops", "out");
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  return outDir;
}

export async function runMember(
  input: WorkspaceRunInput,
  member: WorkspaceMember,
): Promise<RanReport> {
  const config = derivedConfig(member, input.workspaceRootDir);
  const tools = recordTools(input.exec);
  const report = await runGate({
    layers: input.layers(config),
    config,
    options: memberOptions(input.options, member),
    cwd: member.dir,
    env: input.env,
    exec: tools.exec,
    outDir: prepareOut(member.dir),
    now: input.now,
    ...(input.workspaceInstall === undefined ? {} : { workspaceInstall: input.workspaceInstall }),
    describe: () =>
      describeRun({ cwd: member.dir, env: input.env, exec: input.exec, used: tools.used() }),
  });
  writeReport(member.reportPath, report);
  return report;
}

export async function runMembers(input: WorkspaceRunInput): Promise<RanReport[]> {
  const reports: RanReport[] = [];
  for (const member of input.members) reports.push(await runMember(input, member));
  return reports;
}
