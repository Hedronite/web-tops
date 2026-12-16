import { ownValue } from "../../config/own.ts";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { MutationMetric, ShardTime } from "../../config/report.ts";
import type { RawFinding } from "../../report/findings.ts";
import { keyString } from "../../survivors/key.ts";
import { failFinding } from "../hygiene/tooling.ts";
import { zeroCounts, type PartialMutation } from "./partial.ts";
import type { MutationRead, SurvivorRow } from "./read.ts";
import { hashEntries, linesOf, shardOf, type Split } from "./shard.ts";

export type JoinedMutation =
  | { readonly finding: RawFinding }
  | {
      readonly timedOutReason: string;
      readonly unknown: readonly string[];
      readonly counts: MutationMetric;
      readonly times: readonly ShardTime[];
    }
  | {
      readonly read: MutationRead;
      readonly shardStarved: boolean;
      readonly starvedReason: string;
      readonly times: readonly ShardTime[];
      /** The shards (`i/n`) whose dry run was run again without related tests. */
      readonly retried: readonly string[];
    };

export const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isNonNegInt = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

const isPosInt = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1;

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value !== "";

const hasStrings = (raw: Readonly<Record<string, unknown>>, keys: readonly string[]): boolean =>
  keys.every((key) => typeof ownValue(raw, key) === "string");

const hasBooleans = (raw: Readonly<Record<string, unknown>>, keys: readonly string[]): boolean =>
  keys.every((key) => typeof ownValue(raw, key) === "boolean");

function joinFail(rule: string, message: string, file?: string): RawFinding {
  return failFinding("webtops", rule, message, file === undefined ? {} : { file });
}

function fromEntry(
  dir: string,
  entry: { readonly name: string; isDirectory: () => boolean; isFile: () => boolean },
): string[] {
  const full = join(dir, entry.name);
  if (entry.isDirectory()) {
    return collectJsonFiles(full);
  }
  return entry.isFile() && entry.name.endsWith(".json") ? [full] : [];
}

function collectJsonFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => fromEntry(dir, entry))
    .sort();
}

function listPartialFiles(
  joinDir: string,
): { readonly files: string[] } | { readonly finding: RawFinding } {
  try {
    if (!statSync(joinDir).isDirectory()) {
      return { finding: joinFail("join-missing", `${joinDir} is not a directory`) };
    }
  } catch {
    return { finding: joinFail("join-missing", `${joinDir} could not be read`) };
  }
  const files = collectJsonFiles(joinDir);
  return files.length === 0
    ? { finding: joinFail("join-empty", `no partial mutation artifacts found in ${joinDir}`) }
    : { files };
}

function hasCounts(value: unknown): value is MutationMetric {
  if (!isRecord(value)) return false;
  const keys = [
    "killed",
    "timeout",
    "survived",
    "no_coverage",
    "runtime_error",
    "compile_error",
    "ignored",
  ];
  return keys.every((key) => isNonNegInt(ownValue(value, key)));
}

function isSurvivorKey(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasStrings(value, ["file", "function", "mutator", "original", "replacement"]) &&
    isPosInt(value["occurrence"])
  );
}

function isSurvivorRow(value: unknown): value is SurvivorRow {
  return (
    isRecord(value) &&
    hasStrings(value, ["status", "file"]) &&
    isPosInt(value["line"]) &&
    isSurvivorKey(value["key"])
  );
}

const isTime = (value: unknown): boolean =>
  isRecord(value) && isNonNegInt(value["stryker_ms"]) && isNonNegInt(value["budget_ms"]);

const noTimeOrOne = (value: unknown): boolean => value === undefined || isTime(value);

const noRetryOrOne = (value: unknown): boolean =>
  value === undefined || value === "related-false" || value === "sentinel";

function validShardPair(shard: unknown, shards: unknown): boolean {
  return isPosInt(shard) && isPosInt(shards) && shard <= shards;
}

function hasValidHeader(raw: Readonly<Record<string, unknown>>): boolean {
  return (
    raw["version"] === 1 &&
    validShardPair(raw["shard"], raw["shards"]) &&
    isNonEmptyString(raw["base"]) &&
    isNonEmptyString(raw["entriesHash"])
  );
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function hasValidSurvivors(value: unknown): boolean {
  return Array.isArray(value) && value.every(isSurvivorRow);
}

function hasValidBody(raw: Readonly<Record<string, unknown>>): boolean {
  return [
    hasCounts(raw["counts"]),
    hasValidSurvivors(raw["survivors"]),
    isNonNegInt(raw["excluded"]),
    isStringArray(raw["unknown"]),
    hasBooleans(raw, ["timedOut", "starved", "vacuous"]),
    isStringArray(raw["shardEntries"]),
    noTimeOrOne(raw["time"]),
    noRetryOrOne(raw["dryRunRetry"]),
  ].every(Boolean);
}

function isPartialMutation(value: unknown): value is PartialMutation {
  return isRecord(value) && hasValidHeader(value) && hasValidBody(value);
}

function parsePartialFile(
  file: string,
): { readonly partial: PartialMutation } | { readonly finding: RawFinding } {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return isPartialMutation(parsed)
      ? { partial: parsed }
      : {
          finding: joinFail(
            "join-invalid",
            `${file} is not a valid partial mutation artifact`,
            file,
          ),
        };
  } catch {
    return { finding: joinFail("join-unparseable", `${file} is not valid JSON`, file) };
  }
}

function loadAllPartials(
  files: readonly string[],
): { readonly partials: PartialMutation[] } | { readonly finding: RawFinding } {
  const partials: PartialMutation[] = [];
  for (const file of files) {
    const loaded = parsePartialFile(file);
    if ("finding" in loaded) {
      return loaded;
    }
    partials.push(loaded.partial);
  }
  return { partials };
}

function pairMismatch(first: PartialMutation, item: PartialMutation): RawFinding | undefined {
  const tag = `shard ${String(item.shard)}/${String(item.shards)}`;
  if (item.shards !== first.shards) {
    return joinFail("join-mismatch", `${tag} disagrees with shard count ${String(first.shards)}`);
  }
  if (item.base !== first.base) {
    return joinFail("join-mismatch", `${tag} has base ${item.base}, expected ${first.base}`);
  }
  return item.entriesHash === first.entriesHash
    ? undefined
    : joinFail("join-mismatch", `${tag} has mismatched entriesHash`);
}

function checkMetadata(
  first: PartialMutation,
  rest: readonly PartialMutation[],
): RawFinding | undefined {
  for (const item of rest) {
    const mismatch = pairMismatch(first, item);
    if (mismatch !== undefined) {
      return mismatch;
    }
  }
  return undefined;
}

function findMissingShard(seen: ReadonlySet<number>, total: number): RawFinding | undefined {
  for (let index = 1; index <= total; index += 1) {
    if (!seen.has(index)) {
      return joinFail("join-missing-shard", `missing shard ${String(index)}/${String(total)}`);
    }
  }
  return undefined;
}

function checkCompleteness(
  partials: readonly PartialMutation[],
  total: number,
): RawFinding | undefined {
  const seen = new Set<number>();
  for (const item of partials) {
    if (seen.has(item.shard)) {
      return joinFail("join-duplicate", `duplicate shard ${String(item.shard)}/${String(total)}`);
    }
    seen.add(item.shard);
  }
  return findMissingShard(seen, total);
}

/** Every entry is in one shard: the first that is listed a second time is named, with both shards. */
function checkDisjoint(partials: readonly PartialMutation[]): RawFinding | undefined {
  const seen = new Map<string, number>();
  for (const { shard, shardEntries } of partials) {
    for (const entry of shardEntries) {
      const other = seen.get(entry);
      if (other !== undefined) {
        return joinFail(
          "join-entry-duplicate",
          `${entry} is listed by shard ${String(other)} and again by shard ${String(shard)}`,
        );
      }
      seen.set(entry, shard);
    }
  }
  return undefined;
}

/** Together the shards' entries are the set every shard says it was split from. */
function checkCover(entries: readonly string[], hash: string): RawFinding | undefined {
  return hashEntries(entries) === hash
    ? undefined
    : joinFail(
        "join-entries-incomplete",
        `the ${String(entries.length)} entries the shards list are not the set they were split from (entriesHash)`,
      );
}

/** Each shard ran the entries the split of this checkout gives it. */
function checkPlaced(
  partials: readonly PartialMutation[],
  entries: readonly string[],
  split: Split,
): RawFinding | undefined {
  const weigh = split(entries);
  const wrong = partials.find(
    (item) =>
      JSON.stringify(shardOf(entries, item.shard, item.shards, weigh)) !==
      JSON.stringify(item.shardEntries),
  );
  return wrong === undefined
    ? undefined
    : joinFail(
        "join-entries-misplaced",
        `shard ${String(wrong.shard)}/${String(wrong.shards)} did not list the entries the split gives it; ` +
          "every shard and the join must run on one checkout",
      );
}

function checkEntries(
  first: PartialMutation,
  partials: readonly PartialMutation[],
  split: Split,
): RawFinding | undefined {
  const sorted = [...partials].sort((a, b) => a.shard - b.shard);
  const entries = sorted.flatMap((item) => item.shardEntries);
  return (
    checkDisjoint(sorted) ??
    checkCover(entries, first.entriesHash) ??
    checkPlaced(sorted, entries, split)
  );
}

/** A shard with entries ran Stryker and says how long it took; only one with nothing to run may say nothing. */
function checkTimed(partials: readonly PartialMutation[]): RawFinding | undefined {
  const silent = partials.find(
    (item) => item.time === undefined && !(item.vacuous && item.shardEntries.length === 0),
  );
  return (
    silent &&
    joinFail(
      "join-time-missing",
      `shard ${String(silent.shard)}/${String(silent.shards)} ran Stryker and carries no stryker_ms and budget_ms`,
    )
  );
}

function validatePartials(
  first: PartialMutation,
  rest: readonly PartialMutation[],
  split: Split,
): RawFinding | undefined {
  const all = [first, ...rest];
  return (
    checkMetadata(first, rest) ??
    checkCompleteness(all, first.shards) ??
    checkEntries(first, all, split) ??
    checkTimed(all)
  );
}

/** A row for every shard, in the order given: Stryker's time, or vacuous for one that did not run it. */
function timesOf(sorted: readonly PartialMutation[]): ShardTime[] {
  return sorted.map(({ shard, time }) =>
    time === undefined ? { shard, vacuous: true } : { shard, ...time },
  );
}

function addCounts(acc: Record<keyof MutationMetric, number>, next: MutationMetric): void {
  acc.killed += next.killed;
  acc.timeout += next.timeout;
  acc.survived += next.survived;
  acc.no_coverage += next.no_coverage;
  acc.runtime_error += next.runtime_error;
  acc.compile_error += next.compile_error;
  acc.ignored += next.ignored;
}

function sumCounts(partials: readonly PartialMutation[]): MutationMetric {
  const total: Record<keyof MutationMetric, number> = { ...zeroCounts() };
  for (const item of partials) {
    addCounts(total, item.counts);
  }
  return total;
}

function addSurvivor(byKey: Map<string, SurvivorRow>, row: SurvivorRow): void {
  const key = keyString(row.key);
  if (!byKey.has(key)) {
    byKey.set(key, row);
  }
}

function unionSurvivors(partials: readonly PartialMutation[]): SurvivorRow[] {
  const byKey = new Map<string, SurvivorRow>();
  for (const item of partials) {
    for (const row of item.survivors) {
      addSurvivor(byKey, row);
    }
  }
  return [...byKey.values()];
}

function unionUnknown(partials: readonly PartialMutation[]): string[] {
  return [...new Set(partials.flatMap((item) => item.unknown))];
}

/** A shard whose dry run ran again, labelled with its retry kind; the zero-mutant retry keeps its old label. */
function retriedOf(item: PartialMutation): readonly string[] {
  if (item.dryRunRetry === undefined) {
    return [];
  }
  const pair = `${String(item.shard)}/${String(item.shards)}`;
  return [item.dryRunRetry === "sentinel" ? `${pair}:sentinel` : pair];
}

function aggregate(partials: readonly PartialMutation[]): JoinedMutation {
  const sorted = [...partials].sort((a, b) => a.shard - b.shard);
  const counts = sumCounts(sorted);
  const unknown = unionUnknown(sorted);
  const times = timesOf(sorted);
  const timedOut = sorted.filter((item) => item.timedOut);
  if (timedOut.length > 0) {
    const names = timedOut.map((item) => `${String(item.shard)}/${String(item.shards)}`).join(", ");
    return {
      timedOutReason: `shard ${names} timed out at the mutation time budget; a run cut short is never a pass`,
      unknown,
      counts,
      times,
    };
  }
  const starved = sorted.filter((item) => item.starved);
  const shardStarved = starved.length > 0;
  const starvedNames = starved
    .map((item) => `${String(item.shard)}/${String(item.shards)}`)
    .join(", ");
  return {
    read: {
      killed: counts.killed + counts.timeout,
      survivors: unionSurvivors(sorted),
      excluded: sorted.reduce((sum, item) => sum + item.excluded, 0),
      unknown,
      counts,
    },
    shardStarved,
    starvedReason: shardStarved ? `shard ${starvedNames} timed out too many mutants (starved)` : "",
    times,
    retried: sorted.flatMap(retriedOf),
  };
}

function finalizePartials(partials: readonly PartialMutation[], split: Split): JoinedMutation {
  const [first, ...rest] = partials;
  const problem = first === undefined ? undefined : validatePartials(first, rest, split);
  return problem === undefined ? aggregate(partials) : { finding: problem };
}

/** The split where no checkout's manifest is given: by lines. */
const byLines: Split = () => linesOf;

/** Reads, validates, and merges all shard partial artifacts in `joinDir`, failing closed on any mismatch or gap. */
export function loadJoined(joinDir: string, split: Split = byLines): JoinedMutation {
  const listed = listPartialFiles(joinDir);
  if ("finding" in listed) {
    return listed;
  }
  const loaded = loadAllPartials(listed.files);
  return "finding" in loaded ? loaded : finalizePartials(loaded.partials, split);
}
