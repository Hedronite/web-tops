import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { validateReport, type GateReport, type RunBlock } from "../config/report.ts";
import type { RanReport } from "../gate/runner.ts";
import type { GateOptions, RunDescription, ShardSpec, Tier } from "../gate/types.ts";
import type { WorkspaceMember } from "./types.ts";

/** A workspace member's startup identity for deterministic hashing and partitioning. */
export interface MemberKey {
  readonly root: string;
  readonly package: string;
  readonly class?: string;
  readonly config?: { readonly class: string };
}

/** The v1 partial written by workspace-root `--shard i/n` to `.web-tops/out/workspace/shard-<i>.json`. */
export interface WorkspaceShardPartial {
  readonly version: 1;
  readonly shard: number;
  readonly shards: number;
  readonly changed: boolean;
  readonly base: string;
  readonly max_tier: Tier;
  readonly only: string | null;
  readonly memberSetHash: string;
  readonly assigned: readonly string[];
  readonly run: RunBlock;
  readonly members: readonly RanReport[];
}

export interface JoinExpectations {
  readonly joinDir: string;
  readonly members: readonly WorkspaceMember[];
  readonly options: GateOptions;
  readonly base: string;
  readonly run: RunBlock;
}

export type Check<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly problems: readonly string[] };

interface FileRef {
  readonly file: string;
  readonly index: number;
}

interface LoadedPartial {
  readonly file: string;
  readonly partial: WorkspaceShardPartial;
}

const ok = <T>(value: T): Check<T> => ({ ok: true, value });
const fail = (problem: string): Check<never> => ({ ok: false, problems: [problem] });
const failAll = (problems: readonly string[]): Check<never> => ({ ok: false, problems });

function bind<T, U>(check: Check<T>, next: (value: T) => Check<U>): Check<U> {
  return check.ok ? next(check.value) : check;
}

function sortedMembers<T extends MemberKey>(members: readonly T[]): readonly T[] {
  return [...members].sort((left, right) => left.root.localeCompare(right.root));
}

/** SHA-256 over the sorted `{root, package}` pairs of every discovered workspace member. */
export function memberSetHash(members: readonly MemberKey[]): string {
  const payload = sortedMembers(members).map((member) => ({
    root: member.root,
    package: member.package,
  }));
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function validPair(index: number, count: number): boolean {
  return Number.isInteger(index) && Number.isInteger(count) && index >= 1 && index <= count;
}

function validShard(index: number, count: number): boolean {
  return validPair(index, count) && count <= 6;
}

function assertShard(spec: ShardSpec): void {
  if (!validShard(spec.index, spec.count)) {
    throw new RangeError(`invalid workspace shard ${String(spec.index)}/${String(spec.count)}`);
  }
}

const CLASS_WEIGHTS = new Map<string, number>([
  ["web-app", 8],
  ["astro-site", 4],
  ["ui-components", 2],
]);

const classOf = (member: MemberKey): string | undefined => member.class ?? member.config?.class;

const memberWeight = (member: MemberKey): number => {
  const cls = classOf(member);
  return cls === undefined ? 1 : (CLASS_WEIGHTS.get(cls) ?? 1);
};

function lptOrder<T extends MemberKey>(members: readonly T[]): readonly T[] {
  return [...members].sort(
    (left, right) =>
      memberWeight(right) - memberWeight(left) || left.root.localeCompare(right.root),
  );
}

const lightestBucket = (loads: readonly number[]): number =>
  loads.reduce((best, load, i) => (load < (loads[best] ?? 0) ? i : best), 0);

function partitionLpt<T extends MemberKey>(members: readonly T[], count: number): T[][] {
  const loads = Array<number>(count).fill(0);
  const buckets = Array.from({ length: count }, (): T[] => []);
  for (const member of lptOrder(members)) {
    const slot = lightestBucket(loads);
    buckets[slot]?.push(member);
    loads[slot] = (loads[slot] ?? 0) + memberWeight(member);
  }
  return buckets;
}

/** The members assigned to shard `spec.index` by deterministic class-weighted greedy LPT. */
export function shardMembers<T extends MemberKey>(
  members: readonly T[],
  spec: ShardSpec,
): readonly T[] {
  assertShard(spec);
  return sortedMembers(partitionLpt(members, spec.count)[spec.index - 1] ?? []);
}

export function shardDirectory(rootDir: string): string {
  return join(rootDir, ".web-tops", "out", "workspace");
}

export function shardPartialPath(rootDir: string, index: number): string {
  return join(shardDirectory(rootDir), `shard-${String(index)}.json`);
}

export function writeShardPartial(rootDir: string, partial: WorkspaceShardPartial): string {
  const path = shardPartialPath(rootDir, partial.shard);
  mkdirSync(shardDirectory(rootDir), { recursive: true });
  writeFileSync(path, `${JSON.stringify(partial, null, 2)}\n`);
  return path;
}

export function workspaceRunBlock(run: RunDescription): RunBlock {
  return { sha: run.sha, bun: run.bun, node: run.node, tools: run.tools, seed: null };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

const isNonNegInt = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

const isTier = (value: unknown): value is Tier => isNonNegInt(value) && value <= 3;
const isOnly = (value: unknown): value is string | null =>
  value === null || isNonEmptyString(value);
const isNullableNonEmpty = (value: unknown): boolean => value === null || isNonEmptyString(value);
const isNullableSha = (value: unknown): boolean =>
  value === null || (typeof value === "string" && /^[0-9a-f]{40}$/u.test(value));
const isSeed = (value: unknown): boolean => value === null || isNonNegInt(value);
const isMemberSetHash = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);

function isToolRecord(value: unknown): value is Readonly<Record<string, string>> {
  return isRecord(value) && Object.values(value).every(isNonEmptyString);
}

function isRunIdentity(value: Record<string, unknown>): boolean {
  return (
    isNullableSha(value["sha"]) &&
    isNullableNonEmpty(value["bun"]) &&
    isNullableNonEmpty(value["node"])
  );
}

function isRunTail(value: Record<string, unknown>): boolean {
  return isToolRecord(value["tools"]) && isSeed(value["seed"]);
}

function isRunBlock(value: unknown): value is RunBlock {
  return isRecord(value) && isRunIdentity(value) && isRunTail(value);
}

function shardCount(value: unknown): number | undefined {
  return isNonNegInt(value) && value <= 6 ? value : undefined;
}

function shardIndex(value: unknown, count: number): number | undefined {
  return isNonNegInt(value) && value >= 1 && value <= count ? value : undefined;
}

function stringList(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const strings: string[] = [];
  for (const item of value) {
    if (!isNonEmptyString(item)) return undefined;
    strings.push(item);
  }
  return strings;
}

function uniqueStrings(value: unknown): readonly string[] | undefined {
  const strings = stringList(value);
  return strings === undefined
    ? undefined
    : new Set(strings).size === strings.length
      ? strings
      : undefined;
}

function reportExit(report: GateReport): 0 | 1 | undefined {
  return report.exit_code === 0 || report.exit_code === 1 ? report.exit_code : undefined;
}

function memberReport(item: unknown): RanReport | undefined {
  const checked = validateReport(item);
  if (!checked.ok) return undefined;
  const exit = reportExit(checked.value);
  return exit === undefined ? undefined : { ...checked.value, exit_code: exit };
}

function checkVersion(raw: Record<string, unknown>, file: string): Check<1> {
  return raw["version"] === 1 ? ok(1) : fail(`${file}: version must be 1`);
}

function checkPair(
  raw: Record<string, unknown>,
  file: string,
): Check<{ readonly shard: number; readonly shards: number }> {
  const shards = shardCount(raw["shards"]);
  if (shards === undefined) return fail(`${file}: shard/shards are not a valid shard pair`);
  const shard = shardIndex(raw["shard"], shards);
  return shard === undefined
    ? fail(`${file}: shard/shards are not a valid shard pair`)
    : ok({ shard, shards });
}

function checkShard(
  raw: Record<string, unknown>,
  file: string,
  fileIndex: number,
): Check<{ readonly shard: number; readonly shards: number }> {
  return bind(checkVersion(raw, file), () =>
    bind(checkPair(raw, file), (pair) =>
      pair.shard === fileIndex
        ? ok(pair)
        : fail(`${file}: shard number does not match its filename`),
    ),
  );
}

function checkChanged(raw: Record<string, unknown>, file: string): Check<boolean> {
  const value = raw["changed"];
  return typeof value === "boolean" ? ok(value) : fail(`${file}: changed must be a boolean`);
}

function checkBase(raw: Record<string, unknown>, file: string): Check<string> {
  const value = raw["base"];
  return isNonEmptyString(value) ? ok(value) : fail(`${file}: base must be a non-empty string`);
}

function checkTier(raw: Record<string, unknown>, file: string): Check<Tier> {
  const value = raw["max_tier"];
  return isTier(value) ? ok(value) : fail(`${file}: max_tier must be 0..3`);
}

function checkOnly(raw: Record<string, unknown>, file: string): Check<string | null> {
  const value = raw["only"];
  return isOnly(value) ? ok(value) : fail(`${file}: only must be null or a non-empty string`);
}

function checkHeader(
  raw: Record<string, unknown>,
  file: string,
): Check<{
  readonly changed: boolean;
  readonly base: string;
  readonly max_tier: Tier;
  readonly only: string | null;
}> {
  return bind(checkChanged(raw, file), (changed) =>
    bind(checkBase(raw, file), (base) =>
      bind(checkTier(raw, file), (max_tier) =>
        bind(checkOnly(raw, file), (only) => ok({ changed, base, max_tier, only })),
      ),
    ),
  );
}

function checkHash(raw: Record<string, unknown>, file: string): Check<string> {
  const value = raw["memberSetHash"];
  return isMemberSetHash(value)
    ? ok(value)
    : fail(`${file}: memberSetHash must be a SHA-256 hex digest`);
}

function checkAssigned(raw: Record<string, unknown>, file: string): Check<readonly string[]> {
  const value = uniqueStrings(raw["assigned"]);
  return value === undefined ? fail(`${file}: assigned must be a unique string array`) : ok(value);
}

function checkHashAssigned(
  raw: Record<string, unknown>,
  file: string,
): Check<{ readonly memberSetHash: string; readonly assigned: readonly string[] }> {
  return bind(checkHash(raw, file), (memberSetHash) =>
    bind(checkAssigned(raw, file), (assigned) => ok({ memberSetHash, assigned })),
  );
}

function checkRun(raw: Record<string, unknown>, file: string): Check<RunBlock> {
  const value = raw["run"];
  return isRunBlock(value) ? ok(value) : fail(`${file}: run is not a root run block`);
}

function checkReports(raw: Record<string, unknown>, file: string): Check<readonly RanReport[]> {
  const list = raw["members"];
  if (!Array.isArray(list)) return fail(`${file}: embedded member report is invalid`);
  const reports: RanReport[] = [];
  for (const item of list) {
    const report = memberReport(item);
    if (report === undefined) return fail(`${file}: embedded member report is invalid`);
    reports.push(report);
  }
  return ok(reports);
}

function parsePartial(raw: unknown, file: string, fileIndex: number): Check<WorkspaceShardPartial> {
  if (!isRecord(raw)) return fail(`${file}: partial must be an object`);
  return bind(checkShard(raw, file, fileIndex), (shard) =>
    bind(checkHeader(raw, file), (header) =>
      bind(checkHashAssigned(raw, file), (hash) =>
        bind(checkRun(raw, file), (run) =>
          bind(checkReports(raw, file), (members) =>
            ok({ version: 1, ...shard, ...header, ...hash, run, members }),
          ),
        ),
      ),
    ),
  );
}

function refsIn(directory: string): FileRef[] {
  const entries = readdirSync(directory, { withFileTypes: true });
  return entries.flatMap((entry) => {
    const file = join(directory, entry.name);
    if (entry.isDirectory()) return refsIn(file);
    const match = /^shard-(\d+)\.json$/u.exec(entry.name);
    return entry.isFile() && match !== null ? [{ file, index: Number(String(match[1])) }] : [];
  });
}

function joinRefs(joinDir: string): Check<readonly FileRef[]> {
  try {
    if (!statSync(joinDir).isDirectory()) return fail(`${joinDir} is not a directory`);
    const refs = refsIn(joinDir);
    return refs.length === 0 ? fail(`no workspace shard partials found in ${joinDir}`) : ok(refs);
  } catch {
    return fail(`${joinDir} could not be read`);
  }
}

function readPartialFile(ref: FileRef): Check<LoadedPartial> {
  try {
    const raw: unknown = JSON.parse(readFileSync(ref.file, "utf8"));
    return bind(parsePartial(raw, ref.file, ref.index), (partial) =>
      ok({ file: ref.file, partial }),
    );
  } catch {
    return fail(`${ref.file} is not valid JSON`);
  }
}

function readPartials(refs: readonly FileRef[]): Check<readonly LoadedPartial[]> {
  const loaded: LoadedPartial[] = [];
  for (const ref of refs) {
    const result = readPartialFile(ref);
    if (!result.ok) return result;
    loaded.push(result.value);
  }
  return ok(loaded);
}

function joinPartials(joinDir: string): Check<readonly LoadedPartial[]> {
  return bind(joinRefs(joinDir), readPartials);
}

function shardCountProblems(loaded: readonly LoadedPartial[]): string[] {
  const expected = Math.max(...loaded.map((item) => item.partial.shards));
  return loaded
    .filter((item) => item.partial.shards !== expected)
    .map((item) => `${item.file}: shard count differs from ${String(expected)}`);
}

function duplicateShardProblems(loaded: readonly LoadedPartial[]): string[] {
  const seen = new Set<number>();
  const problems: string[] = [];
  for (const item of loaded) {
    const { shard, shards } = item.partial;
    if (seen.has(shard)) {
      problems.push(`${item.file}: duplicate shard ${String(shard)}/${String(shards)}`);
    }
    seen.add(shard);
  }
  return problems;
}

function missingShardProblems(loaded: readonly LoadedPartial[], count: number): string[] {
  const seen = new Set(loaded.map((item) => item.partial.shard));
  const problems: string[] = [];
  for (let index = 1; index <= count; index += 1) {
    if (!seen.has(index)) problems.push(`missing shard ${String(index)}/${String(count)}`);
  }
  return problems;
}

function completenessProblems(loaded: readonly LoadedPartial[]): string[] {
  const count = Math.max(...loaded.map((item) => item.partial.shards));
  return [
    ...shardCountProblems(loaded),
    ...duplicateShardProblems(loaded),
    ...missingShardProblems(loaded, count),
  ];
}

function differing<T>(
  loaded: readonly LoadedPartial[],
  valueOf: (partial: WorkspaceShardPartial) => T,
  expected: T,
  message: string,
): string[] {
  return loaded
    .filter((item) => valueOf(item.partial) !== expected)
    .map((item) => `${item.file}: ${message}`);
}

function metadataProblems(
  loaded: readonly LoadedPartial[],
  expectations: JoinExpectations,
): string[] {
  const expectedHash = memberSetHash(expectations.members);
  return [
    ...differing(
      loaded,
      (partial) => partial.run.sha,
      expectations.run.sha,
      "commit differs from the joining checkout",
    ),
    ...differing(
      loaded,
      (partial) => partial.base,
      expectations.base,
      "base differs from the joining checkout",
    ),
    ...differing(
      loaded,
      (partial) => partial.max_tier,
      expectations.options.maxTier,
      "max_tier differs from the joining options",
    ),
    ...differing(
      loaded,
      (partial) => partial.only,
      expectations.options.only ?? null,
      "only differs from the joining options",
    ),
    ...differing(
      loaded,
      (partial) => partial.memberSetHash,
      expectedHash,
      "memberSetHash differs from the joining workspace",
    ),
    ...differing(
      loaded,
      (partial) => partial.changed,
      expectations.options.changed === true,
      "changed differs from the joining options",
    ),
  ];
}

function unknownRootProblems(
  loaded: readonly LoadedPartial[],
  byRoot: ReadonlyMap<string, WorkspaceMember>,
): string[] {
  const problems: string[] = [];
  for (const item of loaded) {
    for (const root of item.partial.assigned) {
      if (!byRoot.has(root)) problems.push(`${item.file}: unknown member root ${root}`);
    }
  }
  return problems;
}

function reportCountProblems(loaded: readonly LoadedPartial[]): string[] {
  const problems: string[] = [];
  for (const item of loaded) {
    if (item.partial.assigned.length !== item.partial.members.length) {
      problems.push(`${item.file}: assigned roots and embedded reports differ`);
    }
  }
  return problems;
}

function hasMemberReport(member: WorkspaceMember, reports: readonly RanReport[]): boolean {
  return reports.some(
    (report) => report.subject.package === member.package && report.class === member.config.class,
  );
}

function partialReportProblems(
  item: LoadedPartial,
  byRoot: ReadonlyMap<string, WorkspaceMember>,
): string[] {
  const problems: string[] = [];
  for (const root of item.partial.assigned) {
    const member = byRoot.get(root);
    if (member !== undefined && !hasMemberReport(member, item.partial.members)) {
      problems.push(`${item.file}: embedded report does not match member ${root}`);
    }
  }
  return problems;
}

function reportMatchProblems(
  loaded: readonly LoadedPartial[],
  byRoot: ReadonlyMap<string, WorkspaceMember>,
): string[] {
  return loaded.flatMap((item) => partialReportProblems(item, byRoot));
}

function duplicateRootProblems(loaded: readonly LoadedPartial[]): string[] {
  const seen = new Map<string, string>();
  const problems: string[] = [];
  for (const item of loaded) {
    for (const root of item.partial.assigned) {
      const earlier = seen.get(root);
      if (earlier !== undefined) {
        problems.push(`duplicate member root ${root} in ${earlier} and ${item.file}`);
      } else {
        seen.set(root, item.file);
      }
    }
  }
  return problems;
}

function assignmentProblems(
  loaded: readonly LoadedPartial[],
  byRoot: ReadonlyMap<string, WorkspaceMember>,
): string[] {
  return [
    ...unknownRootProblems(loaded, byRoot),
    ...reportCountProblems(loaded),
    ...reportMatchProblems(loaded, byRoot),
    ...duplicateRootProblems(loaded),
  ];
}

function joinProblems(loaded: readonly LoadedPartial[], expectations: JoinExpectations): string[] {
  const completeness = completenessProblems(loaded);
  if (completeness.length > 0) return completeness;
  const byRoot = new Map(expectations.members.map((member) => [member.root, member] as const));
  return [...metadataProblems(loaded, expectations), ...assignmentProblems(loaded, byRoot)];
}

function reportsByPackage(loaded: readonly LoadedPartial[]): Map<string, RanReport> {
  const byPackage = new Map<string, RanReport>();
  for (const item of loaded) {
    for (const report of item.partial.members) {
      byPackage.set(report.subject.package, report);
    }
  }
  return byPackage;
}

function orderedReports(
  members: readonly WorkspaceMember[],
  loaded: readonly LoadedPartial[],
): { readonly reports: readonly RanReport[]; readonly problems: readonly string[] } {
  const byPackage = reportsByPackage(loaded);
  const reports: RanReport[] = [];
  const problems: string[] = [];
  for (const member of members) {
    const report = byPackage.get(member.package);
    if (report === undefined) {
      problems.push(`no shard covers member ${member.root}`);
    } else {
      reports.push(report);
    }
  }
  return { reports, problems };
}

/** Reads and validates the join directory's workspace shard partials, returning reports in discovery order. */
export function readShardReports(expectations: JoinExpectations): Check<readonly RanReport[]> {
  return bind(joinPartials(expectations.joinDir), (loaded) => {
    const problems = joinProblems(loaded, expectations);
    if (problems.length > 0) return failAll(problems);
    const ordered = orderedReports(expectations.members, loaded);
    return ordered.problems.length > 0 ? failAll(ordered.problems) : ok(ordered.reports);
  });
}
