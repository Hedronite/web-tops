import { resolve } from "node:path";
import type { WebTopsConfig } from "../config/types.ts";
import { realExec } from "../gate/exec.ts";
import type { Exec } from "../gate/types.ts";
import type { MemberState } from "./member-config.ts";
import { ackLedger, survivorLedger, trackedProblem } from "./member-paths.ts";
import type { DiscoverOptions, WorkspaceRoot } from "./types.ts";

const line = (where: string, problem: string): string => `workspace member ${where}: ${problem}`;

function collidePath(left: string, right: string): boolean {
  if (left === right) return true;
  return left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

function rootReportCollision(
  rootReport: string,
  memberOutputs: ReadonlyMap<string, string>,
): string | undefined {
  for (const [field, output] of memberOutputs) {
    if (collidePath(rootReport, output)) {
      return `root report path ${rootReport} collides with member ${field} ${output}`;
    }
  }
  return undefined;
}

function nonReportRoot(
  rootOutputs: ReadonlyMap<string, string>,
): readonly (readonly [string, string])[] {
  return [...rootOutputs].filter(([field]) => field !== "report");
}

function memberRootCollision(
  rootOutputs: ReadonlyMap<string, string>,
  memberOutputs: ReadonlyMap<string, string>,
): string | undefined {
  for (const [field, output] of nonReportRoot(rootOutputs)) {
    for (const [memberField, memberOutput] of memberOutputs) {
      if (output === memberOutput) {
        return `member ${memberField} path ${memberOutput} collides with root ${field} ${output}`;
      }
    }
  }
  return undefined;
}

function collision(
  rootReport: string,
  rootOutputs: ReadonlyMap<string, string>,
  memberOutputs: ReadonlyMap<string, string>,
): string | undefined {
  const direct = rootReportCollision(rootReport, memberOutputs);
  if (direct !== undefined) return direct;
  return memberRootCollision(rootOutputs, memberOutputs);
}

export function duplicateProblems(states: readonly MemberState[], rootPackage: string): string[] {
  const seen = new Map<string, string>([[rootPackage, "."]]);
  const problems: string[] = [];
  for (const state of states) {
    const first = seen.get(state.member.package);
    if (first === undefined) {
      seen.set(state.member.package, state.member.root);
      continue;
    }
    problems.push(
      line(
        state.member.root,
        `duplicate package "${state.member.package}" in ${first} and ${state.member.root}`,
      ),
    );
  }
  return problems;
}

function rootOutputsOf(
  dir: string,
  config: WebTopsConfig,
  rootReport: string,
): Map<string, string> {
  return new Map<string, string>([
    ["report", rootReport],
    ["baseline", resolve(dir, config.baseline)],
    ["acks", resolve(dir, ackLedger(config))],
    ["survivors", resolve(dir, survivorLedger(config))],
  ]);
}

async function memberProblemsFor(
  exec: Exec,
  dir: string,
  rootReport: string,
  rootOutputs: ReadonlyMap<string, string>,
  state: MemberState,
): Promise<string[]> {
  const collided = collision(rootReport, rootOutputs, state.outputs);
  const tracked = await trackedProblem(exec, dir, state.member);
  return [
    ...(collided === undefined ? [] : [line(state.member.root, collided)]),
    ...(tracked === undefined ? [] : [tracked]),
  ];
}

export async function validationProblems(
  dir: string,
  root: WorkspaceRoot,
  states: readonly MemberState[],
  rootReport: string,
  options: DiscoverOptions,
  problems: string[],
): Promise<void> {
  const rootOutputs = rootOutputsOf(dir, root.config, rootReport);
  const exec = options.exec ?? realExec;
  for (const state of states) {
    problems.push(...(await memberProblemsFor(exec, dir, rootReport, rootOutputs, state)));
  }
  problems.push(...duplicateProblems(states, root.package));
}
