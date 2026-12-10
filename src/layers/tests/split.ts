import { createHash } from "node:crypto";
import { ownValue } from "../../config/own.ts";
import { isRecord, parseJson } from "../hygiene/tooling.ts";

/**
 * Which test files each CI shard runs (WEB_TOPS.md section 11). Files with a recorded duration go out longest first,
 * each to the shard with the least time so far, so one slow file does not carry a shard's worth of others with it; a
 * file with no record is placed by its path's hash. Balance changes only how long a shard takes: the join proves that
 * the shards' lists together are every test file.
 */

/** Recorded seconds by test file, as the project commits them. */
export type Timings = Readonly<Record<string, number>>;

/** The files, each once, in the order every machine agrees on. */
export const canonical = (files: readonly string[]): string[] => [...new Set(files)].toSorted();

/** A digest of a set of files: equal for equal sets, whatever order they arrive in. */
export const hashFiles = (files: readonly string[]): string =>
  createHash("sha256").update(canonical(files).join("\n")).digest("hex");

/** A shard for a file nothing is recorded about, the same on every machine. */
const hashedShard = (file: string, count: number): number =>
  createHash("sha256").update(file).digest().readUInt32BE(0) % count;

/**
 * What a file costs beside its tests' recorded time: Vitest loads and transforms it, about this long on a hosted
 * runner. Without it the many small files, which record almost nothing, all go to one shard.
 */
const LOAD_SECONDS = 1.5;

interface Shard {
  readonly files: string[];
  seconds: number;
}

/** Longest first, each to the shard with the least recorded time so far; ties keep path order. */
function spread(shards: readonly Shard[], files: readonly string[], timings: Timings): void {
  const known = files
    .flatMap((file) => {
      const seconds = ownValue(timings, file);
      return seconds === undefined ? [] : [{ file, seconds }];
    })
    .sort((left, right) => right.seconds - left.seconds);
  for (const { file, seconds } of known) {
    for (const lightest of [...shards].sort((l, r) => l.seconds - r.seconds).slice(0, 1)) {
      lightest.files.push(file);
      lightest.seconds += seconds + LOAD_SECONDS;
    }
  }
}

/** The files of each of `count` shards, in shard order. Every file is in exactly one. */
export function assignShards(
  files: readonly string[],
  count: number,
  timings: Timings,
): readonly (readonly string[])[] {
  const shards = Array.from({ length: count }, (): Shard => ({ files: [], seconds: 0 }));
  const all = canonical(files);
  spread(shards, all, timings);
  for (const file of all.filter((each) => ownValue(timings, each) === undefined)) {
    shards[hashedShard(file, count)]?.files.push(file);
  }
  return shards.map((shard) => canonical(shard.files));
}

const isSeconds = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

/**
 * The timings in a manifest's text: `{ "seconds": { "<file>": <seconds> } }`. Anything else is no record at all,
 * which only makes the shards less even.
 */
export function readTimings(text: string | undefined): Timings {
  const value = parseJson(text);
  const seconds = isRecord(value) ? value["seconds"] : undefined;
  return isRecord(seconds)
    ? Object.fromEntries(
        Object.entries(seconds).filter((entry): entry is [string, number] => isSeconds(entry[1])),
      )
    : {};
}
