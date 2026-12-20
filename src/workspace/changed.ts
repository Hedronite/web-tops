import { readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { mergeBaseOf } from "../diff/git.ts";
import type { Exec } from "../gate/types.ts";
import type { WorkspaceMember, WorkspaceRoot } from "./types.ts";

interface Dependency {
  readonly name: string;
  readonly spec: string;
}

interface Manifest {
  readonly name: string;
  readonly dependencies: readonly Dependency[];
}

interface ManifestEntry {
  readonly member: WorkspaceMember;
  readonly manifest: Manifest;
}

interface WorkspaceGraph {
  readonly dependents: ReadonlyMap<string, ReadonlySet<string>>;
}

export type ChangedResult =
  | {
      readonly ok: true;
      readonly active: ReadonlySet<string>;
      readonly fallback: boolean;
    }
  | { readonly ok: false; readonly problems: readonly string[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

function dependenciesOf(
  record: Readonly<Record<string, unknown>>,
): readonly Dependency[] | undefined {
  const entries: Dependency[] = [];
  for (const [name, spec] of Object.entries(record)) {
    if (typeof spec !== "string") return undefined;
    entries.push({ name, spec });
  }
  return entries;
}

type DependencySection =
  "dependencies" | "devDependencies" | "peerDependencies" | "optionalDependencies";

function sectionEntries(
  manifest: Readonly<Record<string, unknown>>,
  section: DependencySection,
): readonly Dependency[] | undefined {
  const value = manifest[section];
  if (value === undefined) return [];
  if (!isRecord(value)) return undefined;
  return dependenciesOf(value);
}

function dependencyEntries(
  manifest: Readonly<Record<string, unknown>>,
): readonly Dependency[] | undefined {
  const entries: Dependency[] = [];
  const sections: readonly DependencySection[] = [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
  ];
  for (const section of sections) {
    const part = sectionEntries(manifest, section);
    if (part === undefined) return undefined;
    entries.push(...part);
  }
  return entries;
}

type ParseObject =
  { readonly ok: true; readonly value: Readonly<Record<string, unknown>> } | { readonly ok: false };

function parseObject(text: string): ParseObject {
  try {
    const raw: unknown = JSON.parse(text);
    return isRecord(raw) ? { ok: true, value: raw } : { ok: false };
  } catch {
    return { ok: false };
  }
}

function manifestName(raw: Readonly<Record<string, unknown>>): string | undefined {
  const name = raw["name"];
  return isNonEmptyString(name) ? name : undefined;
}

function parseManifestText(text: string): Manifest | undefined {
  const parsed = parseObject(text);
  if (!parsed.ok) return undefined;
  const name = manifestName(parsed.value);
  if (name === undefined) return undefined;
  const dependencies = dependencyEntries(parsed.value);
  return dependencies === undefined ? undefined : { name, dependencies };
}

function readManifest(member: WorkspaceMember): Manifest | undefined {
  let text: string;
  try {
    text = readFileSync(join(member.dir, "package.json"), "utf8");
  } catch {
    return undefined;
  }
  return parseManifestText(text);
}

function manifestEntries(
  members: readonly WorkspaceMember[],
): readonly ManifestEntry[] | undefined {
  const entries: ManifestEntry[] = [];
  for (const member of members) {
    const manifest = readManifest(member);
    if (manifest === undefined) return undefined;
    entries.push({ member, manifest });
  }
  return entries;
}

function nameMap(entries: readonly ManifestEntry[]): Map<string, WorkspaceMember> | undefined {
  const names = new Map<string, WorkspaceMember>();
  for (const entry of entries) {
    if (names.has(entry.manifest.name)) return undefined;
    names.set(entry.manifest.name, entry.member);
  }
  return names;
}

function canonicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function pathMap(members: readonly WorkspaceMember[]): Map<string, WorkspaceMember> {
  const paths = new Map<string, WorkspaceMember>();
  for (const member of members) {
    paths.set(canonicalPath(member.dir), member);
  }
  return paths;
}

function specPath(spec: string): string | undefined {
  for (const prefix of ["workspace:", "file:", "link:"]) {
    if (spec.startsWith(prefix)) return spec.slice(prefix.length);
  }
  return undefined;
}

function resolveMemberPath(
  path: string,
  baseDir: string,
  paths: ReadonlyMap<string, WorkspaceMember>,
): string | undefined {
  return paths.get(canonicalPath(resolve(baseDir, path)))?.root;
}

function addPathEdge(
  dependents: Map<string, Set<string>>,
  entry: ManifestEntry,
  path: string,
  paths: ReadonlyMap<string, WorkspaceMember>,
  rootDir: string,
): void {
  const local = resolveMemberPath(path, entry.member.dir, paths);
  const target = local ?? resolveMemberPath(path, rootDir, paths);
  if (target !== undefined) addEdge(dependents, target, entry.member.root);
}

function addEdge(
  dependents: Map<string, Set<string>>,
  dependencyRoot: string,
  dependentRoot: string,
): void {
  const set = dependents.get(dependencyRoot) ?? new Set<string>();
  set.add(dependentRoot);
  dependents.set(dependencyRoot, set);
}

function addDependency(
  dependents: Map<string, Set<string>>,
  entry: ManifestEntry,
  dependency: Dependency,
  names: ReadonlyMap<string, WorkspaceMember>,
  paths: ReadonlyMap<string, WorkspaceMember>,
  rootDir: string,
): void {
  const named = names.get(dependency.name);
  if (named !== undefined) addEdge(dependents, named.root, entry.member.root);
  const path = specPath(dependency.spec);
  if (path !== undefined) addPathEdge(dependents, entry, path, paths, rootDir);
}

function addMemberDependencies(
  dependents: Map<string, Set<string>>,
  entry: ManifestEntry,
  names: ReadonlyMap<string, WorkspaceMember>,
  paths: ReadonlyMap<string, WorkspaceMember>,
  rootDir: string,
): void {
  for (const dependency of entry.manifest.dependencies) {
    addDependency(dependents, entry, dependency, names, paths, rootDir);
  }
}

function buildGraph(
  members: readonly WorkspaceMember[],
  rootDir: string,
): WorkspaceGraph | undefined {
  const entries = manifestEntries(members);
  if (entries === undefined) return undefined;
  const names = nameMap(entries);
  if (names === undefined) return undefined;
  const paths = pathMap(members);
  const dependents = new Map<string, Set<string>>();
  for (const entry of entries) addMemberDependencies(dependents, entry, names, paths, rootDir);
  return { dependents };
}

function ownerOf(path: string, members: readonly WorkspaceMember[]): string | undefined {
  let owner: string | undefined;
  let matches = 0;
  for (const member of members) {
    if (path.startsWith(`${member.root}/`)) {
      owner = member.root;
      matches += 1;
    }
  }
  return matches === 1 ? owner : undefined;
}

function classifyPaths(
  paths: readonly string[],
  members: readonly WorkspaceMember[],
): { readonly direct: Set<string>; readonly fallback: boolean } {
  const direct = new Set<string>();
  for (const path of paths) {
    const owner = ownerOf(path, members);
    if (owner === undefined) return { direct, fallback: true };
    direct.add(owner);
  }
  return { direct, fallback: false };
}

function allRoots(members: readonly WorkspaceMember[]): Set<string> {
  return new Set(members.map((member) => member.root));
}

function addDependents(
  dependents: ReadonlyMap<string, ReadonlySet<string>>,
  root: string,
  active: Set<string>,
  queue: string[],
): void {
  const next = dependents.get(root);
  if (next === undefined) return;
  for (const dependent of next) {
    if (active.has(dependent)) continue;
    active.add(dependent);
    queue.push(dependent);
  }
}

function expandDependents(
  dependents: ReadonlyMap<string, ReadonlySet<string>>,
  direct: ReadonlySet<string>,
): ReadonlySet<string> {
  const active = new Set(direct);
  const queue = [...direct];
  for (const root of queue) addDependents(dependents, root, active, queue);
  return active;
}

function splitNull(text: string): string[] {
  return text.split("\0").filter((path) => path !== "");
}

interface RawResult {
  readonly ok: true;
  readonly stdout: string;
}

type RawGit = RawResult | { readonly ok: false; readonly reason: string };

async function gitRaw(exec: Exec, cwd: string, args: readonly string[]): Promise<RawGit> {
  const result = await exec("git", args, { cwd, timeoutMs: 60_000 });
  return result.code === 0
    ? { ok: true, stdout: result.stdout }
    : { ok: false, reason: result.stderr.trim() || "git failed" };
}

function stripTrailingSlash(path: string): string {
  let clean = path;
  while (clean.endsWith("/")) clean = clean.slice(0, -1);
  return clean;
}

function cleanRelative(path: string): string {
  return stripTrailingSlash(path.startsWith("./") ? path.slice(2) : path);
}

function generatedPaths(
  root: WorkspaceRoot,
  members: readonly WorkspaceMember[],
): readonly string[] {
  const paths: string[] = [".web-tops/out", root.config.report.path];
  for (const member of members) {
    paths.push(`${member.root}/.web-tops/out`, member.reportPathRelative);
  }
  return paths.map(cleanRelative);
}

function isGenerated(path: string, generated: readonly string[]): boolean {
  return generated.some((entry) => path === entry || path.startsWith(`${entry}/`));
}

async function inspectPaths(
  exec: Exec,
  root: WorkspaceRoot,
  mergeBase: string,
  members: readonly WorkspaceMember[],
): Promise<
  | { readonly ok: true; readonly paths: readonly string[] }
  | { readonly ok: false; readonly problems: readonly string[] }
> {
  const diff = await gitRaw(exec, root.dir, [
    "-c",
    "core.quotepath=false",
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--no-renames",
    "--name-only",
    "-z",
    "--relative",
    mergeBase,
    "--",
  ]);
  if (!diff.ok) return { ok: false, problems: [`could not diff changed files: ${diff.reason}`] };
  const untracked = await gitRaw(exec, root.dir, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
    "--",
    ".",
  ]);
  if (!untracked.ok) {
    return { ok: false, problems: [`could not list untracked files: ${untracked.reason}`] };
  }
  const generated = generatedPaths(root, members);
  const untrackedPaths = splitNull(untracked.stdout).filter(
    (path) => !isGenerated(path, generated),
  );
  return { ok: true, paths: [...splitNull(diff.stdout), ...untrackedPaths] };
}

async function selectionFor(
  exec: Exec,
  root: WorkspaceRoot,
  mergeBase: string,
  members: readonly WorkspaceMember[],
): Promise<ChangedResult> {
  const inspected = await inspectPaths(exec, root, mergeBase, members);
  if (!inspected.ok) return inspected;
  const classified = classifyPaths(inspected.paths, members);
  if (classified.fallback) return { ok: true, active: allRoots(members), fallback: true };
  const graph = buildGraph(members, root.dir);
  if (graph === undefined) return { ok: true, active: allRoots(members), fallback: true };
  return {
    ok: true,
    active: expandDependents(graph.dependents, classified.direct),
    fallback: false,
  };
}

/** Determines the active member roots for `--changed`, failing closed on an unusable git base. */
export async function changedMemberRoots(
  exec: Exec,
  root: WorkspaceRoot,
  base: string,
  members: readonly WorkspaceMember[],
): Promise<ChangedResult> {
  const merge = await mergeBaseOf(exec, root.dir, base);
  if (!merge.ok) return { ok: false, problems: [merge.reason] };
  return selectionFor(exec, root, merge.value, members);
}
