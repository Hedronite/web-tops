import type { RawFinding } from "../../report/findings.ts";
import { failFinding } from "../hygiene/tooling.ts";
import type { TestsPartial } from "./partial.ts";
import { canonical, hashFiles } from "./split.ts";

/**
 * Whether the shards' partials add up to the whole tests layer (WEB_TOPS.md section 11). The list of test files is
 * the join's own; a partial that disagrees with it, in any way, fails the layer.
 */

const refuse = (rule: string, message: string): RawFinding => failFinding("webtops", rule, message);

const some = (files: readonly string[]): string =>
  `${files.slice(0, 3).join(", ")}${files.length > 3 ? ` and ${String(files.length - 3)} more` : ""}`;

/** Every shard from 1 to n, once each, all of one n. */
function shardNumbers(partials: readonly TestsPartial[]): RawFinding[] {
  const count = Math.max(0, ...partials.map((one) => one.shards));
  const whole = Array.from(
    { length: count },
    (_unused, index) => `${String(index + 1)}/${String(count)}`,
  );
  const found = partials.map((one) => `${String(one.shard)}/${String(one.shards)}`).sort();
  return count > 0 && found.join(" ") === whole.join(" ")
    ? []
    : [
        refuse(
          "tests-join-shards",
          `the join needs every shard once, and holds: ${found.join(" ") || "none"}`,
        ),
      ];
}

function listings(partials: readonly TestsPartial[], expected: readonly string[]): RawFinding[] {
  const own = hashFiles(expected);
  return partials
    .filter((one) => one.all !== own)
    .map((one) =>
      refuse(
        "tests-join-list",
        `shard ${String(one.shard)} listed other test files than this checkout has`,
      ),
    );
}

/** Each of the checkout's test files in exactly one shard's list, and nothing else in any. */
function assignments(partials: readonly TestsPartial[], expected: readonly string[]): RawFinding[] {
  const given = partials.flatMap((one) => [...one.assigned]);
  const seen = new Set(given);
  const wanted = new Set(expected);
  const twice = canonical(given.filter((file, at) => given.indexOf(file) !== at));
  const missing = canonical(expected).filter((file) => !seen.has(file));
  const extra = canonical(given).filter((file) => !wanted.has(file));
  return [
    ...(twice.length === 0
      ? []
      : [refuse("tests-join-files", `given to two shards: ${some(twice)}`)]),
    ...(missing.length === 0
      ? []
      : [refuse("tests-join-files", `given to no shard: ${some(missing)}`)]),
    ...(extra.length === 0
      ? []
      : [refuse("tests-join-files", `not a test file here: ${some(extra)}`)]),
  ];
}

/** What a shard's results name is what it was given. */
function runs(partials: readonly TestsPartial[]): RawFinding[] {
  return partials
    .filter((one) => hashFiles(one.ran) !== hashFiles(one.assigned))
    .map((one) =>
      refuse(
        "tests-join-ran",
        `shard ${String(one.shard)} was given ${String(one.assigned.length)} files and its results name ${String(one.ran.length)}`,
      ),
    );
}

export function verifyShards(
  partials: readonly TestsPartial[],
  expected: readonly string[],
): RawFinding[] {
  return [
    ...shardNumbers(partials),
    ...listings(partials, expected),
    ...assignments(partials, expected),
    ...runs(partials),
  ];
}

/** The merged results count what the shards counted. */
export function verifyTotal(partials: readonly TestsPartial[], merged: unknown): RawFinding[] {
  const summed = partials.reduce((sum, one) => sum + one.total, 0);
  return merged === summed
    ? []
    : [
        refuse(
          "tests-join-total",
          `the merged results count ${String(merged)} tests, the shards ${String(summed)}`,
        ),
      ];
}

/** The merged results name exactly the checkout's test files: the blobs themselves, not only what each shard says. */
export function verifyMerged(ran: readonly string[], expected: readonly string[]): RawFinding[] {
  return hashFiles(ran) === hashFiles(expected)
    ? []
    : [
        refuse(
          "tests-join-files",
          `the merged results name ${String(ran.length)} test files, this checkout has ${String(expected.length)}`,
        ),
      ];
}

/** Each finding once: a failure its shard reported is also in the merged results. */
export function distinct(findings: readonly RawFinding[]): RawFinding[] {
  const key = (one: RawFinding): string =>
    JSON.stringify([one.rule, one.message, one.file ?? null]);
  const byKey = new Map(findings.map((one) => [key(one), one]));
  return [...byKey.values()];
}
