import { readdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { WorkspacePattern } from "./patterns.ts";

export interface WorkspaceCandidate {
  readonly entry: string;
  readonly dir: string;
  readonly real: string;
  readonly root: string;
}

export interface Expansion {
  readonly candidates: readonly WorkspaceCandidate[];
  readonly problems: readonly string[];
}

const line = (entry: string, problem: string): string => `workspace member ${entry}: ${problem}`;

function compareBinary(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function posix(path: string): string {
  return path.split(sep).join("/");
}

function cleanRel(rel: string): boolean {
  return rel !== "" && rel !== "..";
}

function inside(realRoot: string, realDir: string): boolean {
  const rel = relative(realRoot, realDir);
  return cleanRel(rel) && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function candidateFor(
  realRoot: string,
  entry: string,
  dir: string,
  problems: string[],
): WorkspaceCandidate | undefined {
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(dir);
  } catch {
    problems.push(line(entry, `directory "${entry}" does not exist`));
    return undefined;
  }
  if (!stat.isDirectory()) {
    problems.push(line(entry, `"${entry}" is not a directory`));
    return undefined;
  }
  const real = realpathSync(dir);
  if (!inside(realRoot, real)) {
    problems.push(line(entry, `symlink escape: outside workspace root (${real})`));
    return undefined;
  }
  return { entry, dir, real, root: posix(relative(realRoot, real)) };
}

function literalCandidates(
  rootDir: string,
  realRoot: string,
  pattern: WorkspacePattern,
  problems: string[],
): WorkspaceCandidate[] {
  const found = candidateFor(realRoot, pattern.entry, resolve(rootDir, pattern.dir), problems);
  return found === undefined ? [] : [found];
}

function statDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function childDirs(base: string, entry: string, problems: string[]): readonly string[] {
  if (!statDirectory(base)) {
    problems.push(line(entry, `directory "${entry}" does not exist`));
    return [];
  }
  const names = readdirSync(base).sort(compareBinary);
  const dirs = names.filter((name) => statDirectory(join(base, name)));
  if (dirs.length === 0) problems.push(line(entry, "matches no member directories"));
  return dirs;
}

function globCandidates(
  rootDir: string,
  realRoot: string,
  pattern: WorkspacePattern,
  problems: string[],
): WorkspaceCandidate[] {
  const base = resolve(rootDir, pattern.dir);
  return childDirs(base, pattern.entry, problems).flatMap((name) => {
    const found = candidateFor(realRoot, pattern.entry, join(base, name), problems);
    return found === undefined ? [] : [found];
  });
}

function candidatesOf(
  rootDir: string,
  realRoot: string,
  pattern: WorkspacePattern,
  problems: string[],
): WorkspaceCandidate[] {
  return pattern.kind === "literal"
    ? literalCandidates(rootDir, realRoot, pattern, problems)
    : globCandidates(rootDir, realRoot, pattern, problems);
}

function addCandidate(
  candidate: WorkspaceCandidate,
  byReal: Map<string, WorkspaceCandidate>,
  unique: WorkspaceCandidate[],
  problems: string[],
): void {
  const first = byReal.get(candidate.real);
  if (first === undefined) {
    byReal.set(candidate.real, candidate);
    unique.push(candidate);
    return;
  }
  problems.push(
    line(
      candidate.root,
      `duplicate member directory: ${candidate.root} (matched by ${first.entry} and ${candidate.entry})`,
    ),
  );
}

/** Expands validated workspace patterns into sorted, contained, duplicate-free member directories. */
export function expandWorkspace(
  rootDir: string,
  realRoot: string,
  patterns: readonly WorkspacePattern[],
): Expansion {
  const byReal = new Map<string, WorkspaceCandidate>();
  const unique: WorkspaceCandidate[] = [];
  const problems: string[] = [];
  for (const pattern of patterns) {
    for (const candidate of candidatesOf(rootDir, realRoot, pattern, problems)) {
      addCandidate(candidate, byReal, unique, problems);
    }
  }
  return {
    candidates: unique.sort((left, right) => compareBinary(left.root, right.root)),
    problems,
  };
}
