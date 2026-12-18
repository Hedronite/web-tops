import { isAbsolute, relative, resolve, sep } from "node:path";
import type { WebTopsConfig } from "../config/types.ts";
import { writeTargetProblem } from "../config/write-target.ts";
import type { Exec } from "../gate/types.ts";
import type { WorkspaceCandidate } from "./expand.ts";
import type { WorkspaceMember } from "./types.ts";

const line = (where: string, problem: string): string => `workspace member ${where}: ${problem}`;

export function survivorLedger(config: WebTopsConfig): string {
  return config.gates?.mutation?.ledger ?? ".web-tops/survivors.yaml";
}

export function ackLedger(config: WebTopsConfig): string {
  return config.laws?.ack_ledger ?? ".web-tops/acks.yaml";
}

function writeTargetFor(
  memberDir: string,
  field: string,
  value: string,
  outputs: Map<string, string>,
  problems: string[],
): void {
  const path = resolve(memberDir, value);
  outputs.set(field, path);
  const reason = writeTargetProblem(memberDir, path, "must name a file inside the member");
  if (reason !== undefined) problems.push(`${field} "${value}" ${reason}`);
}

export function memberWriteProblems(
  memberDir: string,
  config: WebTopsConfig,
): { readonly problems: readonly string[]; readonly outputs: ReadonlyMap<string, string> } {
  const outputs = new Map<string, string>();
  const problems: string[] = [];
  const fields: readonly (readonly [string, string])[] = [
    ["report.path", config.report.path],
    ["baseline", config.baseline],
    ["survivors ledger", survivorLedger(config)],
    ["ack ledger", ackLedger(config)],
  ];
  for (const [field, value] of fields) writeTargetFor(memberDir, field, value, outputs, problems);
  return { problems, outputs };
}

export function reportPathOf(
  outputs: ReadonlyMap<string, string>,
  candidate: WorkspaceCandidate,
  config: WebTopsConfig,
): string {
  return outputs.get("report.path") ?? resolve(candidate.dir, config.report.path);
}

function reportRel(rootDir: string, reportPath: string): string | undefined {
  const rel = relative(rootDir, reportPath);
  return rel.startsWith("..") || isAbsolute(rel) ? undefined : rel;
}

export async function trackedProblem(
  exec: Exec,
  rootDir: string,
  member: WorkspaceMember,
): Promise<string | undefined> {
  const rel = reportRel(rootDir, member.reportPath);
  if (rel === undefined) return undefined;
  const result = await exec("git", ["--literal-pathspecs", "ls-files", "--", rel], {
    cwd: rootDir,
  });
  if (result.code !== 0 || result.stdout.trim() === "") return undefined;
  return line(member.root, `report.path names ${rel.split(sep).join("/")}, a file git tracks`);
}
