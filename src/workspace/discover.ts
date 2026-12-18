import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownValue } from "../config/own.ts";
import type { WebTopsConfig } from "../config/types.ts";
import { checkConfigFile } from "../config/validate.ts";
import { expandWorkspace, type WorkspaceCandidate } from "./expand.ts";
import { validationProblems } from "./checks.ts";
import { memberStateFor, type MemberState } from "./member-config.ts";
import { parseWorkspaces, type WorkspacePattern } from "./patterns.ts";
import type { DiscoverOptions, WorkspaceDiscovery, WorkspaceRoot } from "./types.ts";

const line = (where: string, problem: string): string => `workspace member ${where}: ${problem}`;
type Read<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly problems: readonly string[] };
type ReadOne<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function packageValue(path: string): ReadOne<unknown> {
  if (!existsSync(path)) return { ok: false, problem: "missing package.json" };
  try {
    return { ok: true, value: JSON.parse(readFileSync(path, "utf8")) };
  } catch (error: unknown) {
    return { ok: false, problem: `package.json is not valid JSON: ${String(error)}` };
  }
}

function readRootPackage(
  rootDir: string,
): Read<{ readonly pkg: Record<string, unknown>; readonly patterns: readonly WorkspacePattern[] }> {
  const read = packageValue(join(rootDir, "package.json"));
  if (!read.ok) return { ok: false, problems: [line(".", read.problem)] };
  if (!isRecord(read.value))
    return { ok: false, problems: [line(".", "root package.json must be an object")] };
  const parsed = parseWorkspaces(read.value);
  if (!parsed.ok)
    return { ok: false, problems: parsed.problems.map((problem) => line(".", problem)) };
  return { ok: true, value: { pkg: read.value, patterns: parsed.value.patterns } };
}

function rootConfigOf(dir: string, options: DiscoverOptions): Read<WebTopsConfig> {
  if (options.rootConfig !== undefined) return { ok: true, value: options.rootConfig };
  const checked = checkConfigFile(join(dir, "web-tops.yaml"));
  return checked.ok
    ? { ok: true, value: checked.value }
    : {
        ok: false,
        problems: checked.problems.map((problem) =>
          line(".", `${problem.pointer}: ${problem.message}`),
        ),
      };
}

function realRootOf(dir: string): ReadOne<string> {
  try {
    return { ok: true, value: realpathSync(dir) };
  } catch (error: unknown) {
    return { ok: false, problem: `workspace root cannot be read: ${String(error)}` };
  }
}

function rootPackageName(pkg: Record<string, unknown>, config: WebTopsConfig): string {
  const name = ownValue(pkg, "name");
  return typeof name === "string" && name !== "" ? name : config.package;
}

interface RootPart {
  readonly root: WorkspaceRoot;
  readonly pkg: Record<string, unknown>;
  readonly patterns: readonly WorkspacePattern[];
}

function rootPartOf(dir: string, options: DiscoverOptions): Read<RootPart> {
  const real = realRootOf(dir);
  if (!real.ok) return { ok: false, problems: [line(".", real.problem)] };
  const config = rootConfigOf(dir, options);
  if (!config.ok) return config;
  const read = readRootPackage(dir);
  if (!read.ok) return { ok: false, problems: [...read.problems] };
  const root: WorkspaceRoot = {
    dir,
    real: real.value,
    config: config.value,
    package: rootPackageName(read.value.pkg, config.value),
    protocol: config.value.protocol,
  };
  return { ok: true, value: { root, pkg: read.value.pkg, patterns: read.value.patterns } };
}

function memberStates(
  candidates: readonly WorkspaceCandidate[],
  root: WorkspaceRoot,
  problems: string[],
): MemberState[] {
  const states: MemberState[] = [];
  for (const candidate of candidates) {
    const state = memberStateFor(candidate, root.dir, root.config, problems);
    if (state !== undefined) states.push(state);
  }
  return states;
}

function rootReportOf(dir: string, options: DiscoverOptions, config: WebTopsConfig): string {
  return options.rootReportPath ?? resolve(dir, config.report.path);
}

/** Discovers every member package of a workspace root in deterministic order, collecting all problems. */
export async function discoverWorkspace(
  rootDir: string,
  options: DiscoverOptions = {},
): Promise<WorkspaceDiscovery> {
  const dir = resolve(rootDir);
  const part = rootPartOf(dir, options);
  if (!part.ok) return { ok: false, problems: part.problems };
  const expanded = expandWorkspace(dir, part.value.root.real, part.value.patterns);
  const problems = [...expanded.problems];
  const states = memberStates(expanded.candidates, part.value.root, problems);
  await validationProblems(
    dir,
    part.value.root,
    states,
    rootReportOf(dir, options, part.value.root.config),
    options,
    problems,
  );
  return problems.length > 0
    ? { ok: false, problems }
    : { ok: true, root: part.value.root, members: states.map((state) => state.member) };
}
