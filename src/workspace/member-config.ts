import { existsSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { profileFor } from "../config/profiles.ts";
import { readProject } from "../config/project.ts";
import type { Problem, WebTopsConfig } from "../config/types.ts";
import { checkConfigFile, loadConfig } from "../config/validate.ts";
import { toGateConfig } from "../gate/adapter.ts";
import type { GateConfig } from "../gate/types.ts";
import type { WorkspaceCandidate } from "./expand.ts";
import type { WorkspaceMember } from "./types.ts";
import { memberWriteProblems, reportPathOf } from "./member-paths.ts";

const line = (where: string, problem: string): string => `workspace member ${where}: ${problem}`;

export interface MemberState {
  readonly member: WorkspaceMember;
  readonly outputs: ReadonlyMap<string, string>;
}

function configProblem(problem: Problem): string {
  return `${problem.pointer === "" ? "(document)" : problem.pointer}: ${problem.message}`;
}

function loadMemberRaw(
  candidate: WorkspaceCandidate,
  problems: string[],
): WebTopsConfig | undefined {
  const configPath = join(candidate.dir, "web-tops.yaml");
  if (!existsSync(configPath)) {
    problems.push(line(candidate.root, "missing web-tops.yaml"));
    return undefined;
  }
  const loaded = loadConfig(configPath);
  if (!loaded.ok) {
    for (const problem of loaded.problems)
      problems.push(line(candidate.root, configProblem(problem)));
    return undefined;
  }
  return loaded.value;
}

function classProblem(config: WebTopsConfig): string | undefined {
  if (config.class === "workspace-root") return "nested workspace-root is not allowed";
  return profileFor(config.class) === undefined
    ? `class "${config.class}" has no launch profile`
    : undefined;
}

function checkedMember(candidate: WorkspaceCandidate, problems: string[]): boolean {
  const checked = checkConfigFile(join(candidate.dir, "web-tops.yaml"), { cwd: candidate.dir });
  if (checked.ok) return true;
  for (const problem of checked.problems)
    problems.push(line(candidate.root, configProblem(problem)));
  return false;
}

function protocolProblem(config: WebTopsConfig, rootConfig: WebTopsConfig): string | undefined {
  return config.protocol === rootConfig.protocol
    ? undefined
    : `protocol "${config.protocol}" does not match workspace root protocol "${rootConfig.protocol}"`;
}

function shapeProblems(
  candidate: WorkspaceCandidate,
  config: WebTopsConfig,
  rootConfig: WebTopsConfig,
  problems: string[],
): string[] {
  const classIssue = classProblem(config);
  if (classIssue !== undefined) return [line(candidate.root, classIssue)];
  if (!checkedMember(candidate, problems)) return [];
  const protocolIssue = protocolProblem(config, rootConfig);
  return protocolIssue === undefined ? [] : [line(candidate.root, protocolIssue)];
}

function memberConfig(
  candidate: WorkspaceCandidate,
  rootConfig: WebTopsConfig,
  problems: string[],
): { readonly config: WebTopsConfig; readonly gateConfig: GateConfig } | undefined {
  const config = loadMemberRaw(candidate, problems);
  if (config === undefined) return undefined;
  const shape = shapeProblems(candidate, config, rootConfig, problems);
  if (shape.length > 0) {
    problems.push(...shape);
    return undefined;
  }
  return { config, gateConfig: toGateConfig(config, readProject(candidate.dir)) };
}

/** Loads one member config, validates its shape, and builds its in-memory state with write targets. */
export function memberStateFor(
  candidate: WorkspaceCandidate,
  rootDir: string,
  rootConfig: WebTopsConfig,
  problems: string[],
): MemberState | undefined {
  const found = memberConfig(candidate, rootConfig, problems);
  if (found === undefined) return undefined;
  const writes = memberWriteProblems(candidate.dir, found.config);
  for (const problem of writes.problems) problems.push(line(candidate.root, problem));
  const reportPath = reportPathOf(writes.outputs, candidate, found.config);
  const member: WorkspaceMember = {
    root: candidate.root,
    dir: candidate.dir,
    real: candidate.real,
    package: found.config.package,
    config: found.config,
    gateConfig: found.gateConfig,
    reportPath,
    reportPathRelative: relative(rootDir, reportPath).split(sep).join("/"),
  };
  return { member, outputs: writes.outputs };
}
