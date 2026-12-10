import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { RawFinding } from "../../report/findings.ts";
import type { ExecResult, LayerContext, LayerResult, ShardSpec } from "../../gate/types.ts";
import {
  arrayOf,
  isRecord,
  failFinding,
  launchFailure,
  parseJson,
  printed,
  readOutput,
  records,
  relativeTo,
  runTool,
  tail,
} from "../hygiene/tooling.ts";
import { blobFile, parsePartial, PARTIAL_FILE, type TestsPartial } from "./partial.ts";
import { writeShardConfig } from "./shard-config.ts";
import { assignShards, canonical, hashFiles, readTimings } from "./split.ts";
import { distinct, verifyMerged, verifyShards, verifyTotal } from "./verify.ts";

/**
 * The tests layer split across CI shards (WEB_TOPS.md section 11): a `--shard` run runs the files assigned to it
 * and keeps a blob and a partial; the `--join` run checks the partials against its own list of test files, merges
 * the blobs and judges the merged results as one run's.
 */

/** Where the project commits what each test file took, to even out the shards. */
export const TIMINGS_FILE = ".web-tops/test-timings.json";

/** What a mode borrows from the unsharded layer, so both run Vitest and read it the same way. */
export interface TestsKit {
  readonly timeoutMs: number;
  readonly config: (directory: string) => string;
  readonly args: (seed: number | undefined, json: string, config: string) => string[];
  readonly read: (
    path: string,
    result: ExecResult,
  ) => { readonly report: Record<string, unknown> } | { readonly finding: RawFinding };
  readonly judge: (report: Record<string, unknown>) => RawFinding[];
  readonly runFailure: (found: readonly RawFinding[], result: ExecResult) => RawFinding[];
  readonly artifacts: (directory: string) => Record<string, string>;
  readonly seed: () => number | undefined;
  readonly noTests: () => RawFinding;
  /** Whether the checkout's config, loaded from `directory`'s, sets `coverage.reportOnFailure`. */
  readonly reportsOnFailure: (directory: string) => boolean;
}

type Stop = { readonly finding: RawFinding };

const failed = (findings: readonly RawFinding[]): LayerResult => ({
  verdict: "fail",
  findings: [...findings],
  artifacts: {},
});

const refuse = (rule: string, message: string): RawFinding => failFinding("webtops", rule, message);

function listed(
  ctx: LayerContext,
  kit: TestsKit,
  path: string,
  result: ExecResult,
): { readonly files: string[] } | Stop {
  const value = parseJson(readOutput(path));
  const files = canonical(
    records(value).map((entry) => relativeTo(ctx.cwd, String(entry["file"]))),
  );
  if (result.code !== 0) {
    return {
      finding: refuse(
        "tests-list",
        `vitest did not list the test files: ${tail(printed(result, "stderr"), 4)}`,
      ),
    };
  }
  // No test file at all is the finding an unsharded run gives for it.
  return files.length > 0 ? { files } : { finding: kit.noTests() };
}

/** Every test file of this checkout, as Vitest collects them with the gate's config. */
async function listFiles(
  ctx: LayerContext,
  kit: TestsKit,
  config: string,
  directory: string,
): Promise<{ readonly files: string[] } | Stop> {
  const json = join(directory, "files-listed.json");
  const args = ["list", `--config=${relative(ctx.cwd, config)}`, "--filesOnly", `--json=${json}`];
  const result = await runTool(ctx, "vitest", args, kit.timeoutMs);
  const launch = launchFailure("vitest", "vitest", result);
  return launch === undefined ? listed(ctx, kit, json, result) : { finding: launch };
}

interface Ran {
  readonly ran: readonly string[];
  readonly total: number;
  readonly findings: readonly RawFinding[];
}

/** One Vitest run, read and judged as the unsharded layer reads one. */
async function judgedRun(
  ctx: LayerContext,
  kit: TestsKit,
  args: readonly string[],
  json: string,
): Promise<{ readonly report: Record<string, unknown>; readonly findings: RawFinding[] } | Stop> {
  const result = await runTool(ctx, "vitest", args, kit.timeoutMs);
  const launch = launchFailure("vitest", "vitest", result);
  if (launch !== undefined) {
    return { finding: launch };
  }
  const read = kit.read(json, result);
  return "finding" in read
    ? read
    : { report: read.report, findings: kit.runFailure(kit.judge(read.report), result) };
}

/** The files a run's results name. */
const namesIn = (ctx: LayerContext, report: Record<string, unknown>): string[] =>
  canonical(
    records(report["testResults"]).map((file) => relativeTo(ctx.cwd, String(file["name"]))),
  );

/** A fresh `.web-tops/out/tests/`: nothing an earlier run left there is read as this one's. */
function freshDirectory(ctx: LayerContext): string {
  const directory = join(ctx.outDir, "tests");
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
  return directory;
}

interface ShardRun {
  readonly spec: ShardSpec;
  readonly seed: number | undefined;
  /** `.web-tops/out/tests`, and the shard's own folder under it, which CI uploads. */
  readonly directory: string;
  readonly folder: string;
  readonly config: string;
}

/** The shard's assigned files, run by Vitest; a shard given none runs nothing. */
async function runAssigned(
  ctx: LayerContext,
  kit: TestsKit,
  shard: ShardRun,
  assigned: readonly string[],
): Promise<Ran | Stop> {
  if (assigned.length === 0) {
    return { ran: [], total: 0, findings: [] };
  }
  const list = join(shard.folder, "files.json");
  writeFileSync(list, JSON.stringify(assigned));
  const config = writeShardConfig(ctx.cwd, shard.directory, list);
  const json = join(shard.directory, "vitest.json");
  const args = [
    ...kit.args(shard.seed, json, config),
    "--reporter=blob",
    `--outputFile.blob=${join(shard.folder, blobFile(shard.spec.index))}`,
  ];
  const done = await judgedRun(ctx, kit, args, json);
  if ("finding" in done) {
    return done;
  }
  const report = done.report;
  return {
    ran: namesIn(ctx, report),
    total: Number(report["numTotalTests"]),
    findings: done.findings,
  };
}

function shardResult(
  kit: TestsKit,
  shard: ShardRun,
  partial: TestsPartial,
  files: number,
): LayerResult {
  const note: RawFinding = {
    tool: "webtops",
    rule: "tests-shard",
    verdict: "pass",
    message: `shard ${String(partial.shard)}/${String(partial.shards)} ran ${String(partial.assigned.length)} of ${String(files)} test files, seed ${String(partial.seed)}; judged with the other shards at the join`,
  };
  return {
    verdict: partial.findings.length > 0 ? "fail" : "pass",
    findings: [...partial.findings, note],
    artifacts: kit.artifacts(shard.directory),
    ...(shard.seed === undefined ? {} : { seed: shard.seed }),
  };
}

/** The files this shard is given, from the project's recorded timings. */
function assignedTo(
  ctx: LayerContext,
  spec: ShardSpec,
  files: readonly string[],
): readonly string[] {
  const timings = readTimings(readOutput(join(ctx.cwd, TIMINGS_FILE)));
  return assignShards(files, spec.count, timings)
    .slice(spec.index - 1, spec.index)
    .flat();
}

export async function runShard(
  ctx: LayerContext,
  kit: TestsKit,
  spec: ShardSpec,
): Promise<LayerResult> {
  const directory = freshDirectory(ctx);
  const folder = join(directory, "shard");
  mkdirSync(folder);
  const config = kit.config(directory);
  const list = await listFiles(ctx, kit, config, directory);
  if ("finding" in list) {
    return failed([list.finding]);
  }
  const assigned = assignedTo(ctx, spec, list.files);
  const shard: ShardRun = { spec, seed: kit.seed(), directory, folder, config };
  const done = await runAssigned(ctx, kit, shard, assigned);
  if ("finding" in done) {
    return failed([done.finding]);
  }
  const partial: TestsPartial = {
    shard: spec.index,
    shards: spec.count,
    seed: shard.seed ?? null,
    all: hashFiles(list.files),
    assigned,
    ...done,
  };
  writeFileSync(join(folder, PARTIAL_FILE), JSON.stringify(partial));
  return shardResult(kit, shard, partial, list.files.length);
}

interface Loaded {
  readonly partial: TestsPartial;
  readonly blob: string;
}

/** The partial in one downloaded folder, and where its blob should be. */
function loadOne(folder: string): Loaded | Stop {
  const partial = parsePartial(readOutput(join(folder, PARTIAL_FILE)));
  return partial === undefined
    ? { finding: refuse("tests-join-partial", `${folder} holds no readable ${PARTIAL_FILE}`) }
    : { partial, blob: join(folder, blobFile(partial.shard)) };
}

/** Every shard's folder under the directory CI downloaded them into. */
function loadAll(root: string): readonly (Loaded | Stop)[] {
  return existsSync(root)
    ? readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => loadOne(join(root, entry.name)))
    : [];
}

/** A shard that was given files left a blob of their results. */
const blobless = (loaded: readonly Loaded[]): RawFinding[] =>
  loaded
    .filter((one) => one.partial.assigned.length > 0 && !existsSync(one.blob))
    .map((one) =>
      refuse("tests-join-blob", `shard ${String(one.partial.shard)} left no blob report`),
    );

interface Joining {
  readonly directory: string;
  readonly config: string;
  /** Every test file of this checkout, listed here. */
  readonly files: readonly string[];
}

/** What gates 3 and 4 judge. */
const COVERAGE_ARTIFACTS: ReadonlySet<string> = new Set(["lcov", "coverage-json"]);

/**
 * The join hands coverage on only where one run would have it (`oneRunReports`) and the shards add up to the whole
 * suite.
 */
const handedOn = (all: Record<string, string>, whole: boolean): Record<string, string> =>
  Object.fromEntries(
    Object.entries(all).filter(([name]) => whole || !COVERAGE_ARTIFACTS.has(name)),
  );

/**
 * Whether one run of the whole suite would have left a coverage report. This is Vitest's own rule, copied here so that
 * the join takes no shard's word for it: no report where any test or suite failed (a file that did not load is a
 * failed suite), unless the project sets `coverage.reportOnFailure`. The merge writes a report whatever the tests did,
 * so it cannot be asked. `parity.test.ts` holds one run and a join to the same answer, and fails if Vitest's rule moves.
 */
const oneRunReports = (results: Record<string, unknown>, onFailure: boolean): boolean =>
  onFailure || (results["numFailedTests"] === 0 && results["numFailedTestSuites"] === 0);

/** The shards add up to the whole suite, and one run of it would have left a report. */
const asOneRun = (
  short: readonly RawFinding[],
  results: Record<string, unknown>,
  onFailure: boolean,
): boolean => short.length === 0 && oneRunReports(results, onFailure);

async function merged(
  ctx: LayerContext,
  kit: TestsKit,
  joining: Joining,
  loaded: readonly Loaded[],
): Promise<LayerResult> {
  const { directory, config, files } = joining;
  const blobs = join(directory, "blobs");
  mkdirSync(blobs);
  for (const one of loaded.filter((each) => existsSync(each.blob))) {
    copyFileSync(one.blob, join(blobs, blobFile(one.partial.shard)));
  }
  const json = join(directory, "vitest.json");
  const args = [...kit.args(undefined, json, config), `--merge-reports=${blobs}`];
  const done = await judgedRun(ctx, kit, args, json);
  if ("finding" in done) {
    return failed([done.finding]);
  }
  const partials = loaded.map((one) => one.partial);
  const short = [
    ...verifyTotal(partials, done.report["numTotalTests"]),
    ...verifyMerged(namesIn(ctx, done.report), files),
  ];
  const findings = distinct([
    ...partials.flatMap((one) => [...one.findings]),
    ...done.findings,
    ...short,
  ]);
  return {
    verdict: findings.length > 0 ? "fail" : "pass",
    findings,
    artifacts: handedOn(
      kit.artifacts(directory),
      asOneRun(short, done.report, kit.reportsOnFailure(directory)),
    ),
  };
}

/**
 * Whether a blob carries coverage: the fourth field of Vitest's flat table, an object keyed by source file. A blob
 * read no such way carries none.
 */
function carriesCoverage(blob: string): boolean {
  const table = arrayOf(parseJson(readOutput(blob)));
  const coverage = table[Number(arrayOf(table[0])[3])];
  return isRecord(coverage) && Object.keys(coverage).length > 0;
}

/** The blob of a shard that ran files carries their coverage; without it the merged coverage is short. */
const uncovered = (loaded: readonly Loaded[]): RawFinding[] =>
  loaded
    .filter(({ blob }) => existsSync(blob) && !carriesCoverage(blob))
    .map(({ partial }) =>
      refuse("tests-join-coverage", `shard ${String(partial.shard)}'s blob carries no coverage`),
    );

/** The shards' partials, and everything that keeps them from adding up to this checkout's tests. */
function gathered(
  root: string,
  files: readonly string[],
): { readonly loaded: readonly Loaded[]; readonly problems: readonly RawFinding[] } {
  const folders = loadAll(root);
  const loaded = folders.flatMap((one) => ("partial" in one ? [one] : []));
  const short = [
    ...folders.flatMap((one) => ("finding" in one ? [one.finding] : [])),
    ...blobless(loaded),
    ...uncovered(loaded),
    ...verifyShards(
      loaded.map((one) => one.partial),
      files,
    ),
  ];
  // What a shard found is still reported beside what is wrong with the set.
  const found = short.length > 0 ? loaded.flatMap((one) => [...one.partial.findings]) : [];
  return { loaded, problems: distinct([...short, ...found]) };
}

export async function runJoin(
  ctx: LayerContext,
  kit: TestsKit,
  root: string | undefined,
): Promise<LayerResult> {
  if (root === undefined) {
    return failed([
      refuse("tests-join-missing", "--join needs --join-tests <dir>, the shards' test partials"),
    ]);
  }
  const directory = freshDirectory(ctx);
  const config = kit.config(directory);
  // The list of test files is this checkout's own, never a shard's.
  const list = await listFiles(ctx, kit, config, directory);
  if ("finding" in list) {
    return failed([list.finding]);
  }
  const { loaded, problems } = gathered(resolve(ctx.cwd, root), list.files);
  return problems.length > 0
    ? failed(problems)
    : merged(ctx, kit, { directory, config, files: list.files }, loaded);
}
