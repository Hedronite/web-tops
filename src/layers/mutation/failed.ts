import type { ExecResult } from "../../gate/types.ts";
import type { RawFinding } from "../../report/findings.ts";
import { failFinding, launchFailure, tail } from "../hygiene/tooling.ts";

/** The reason of a vacuous run: nothing in scope to mutate. */
export const VACUOUS = "no source file or function is in scope to mutate";

/** How many lines of what Stryker printed a failure quotes: the reason of a dry run is on stdout. */
export const OUT_LINES = 30;

/** Stryker's logger prefix: the time, the process, the level and the logger's name (colours are removed first). */
const STAMP = String.raw`\d{2}:\d{2}:\d{2} \(\d+\) `;

/** The line Stryker's dry run logs when none of the tests it was given ran (its ConfigError, 3-dry-run-executor). */
const NO_TESTS_LINE = new RegExp(
  `^${STAMP}ERROR Stryker No tests were executed\\. Stryker will exit prematurely\\. Please check your configuration\\.$`,
  "u",
);

/** The same error as it ends the process: its type and message. */
const NO_TESTS_ERROR =
  /^ConfigError: No tests were executed\. Stryker will exit prematurely\. Please check your configuration\.$/u;

/** What the instrumenter logs once the files are read: `Instrumented 1 source file(s) with 0 mutant(s)`. */
const INSTRUMENTED = new RegExp(
  `^${STAMP}INFO Instrumenter Instrumented (\\d+) source file\\(s\\) with (\\d+) mutant\\(s\\)$`,
  "u",
);

/** Stryker's logger colours each level and name when it writes to a terminal; a piped run still carries them. */
const COLOUR = new RegExp(String.raw`\u001B\[[0-9;]*m`, "gu");

const linesOf = (text: string): string[] =>
  text
    .replace(COLOUR, "")
    .split(/\r?\n/u)
    .map((line) => line.trimEnd());

/** Stryker ended by failing on its own, with no signal and no timeout: the only way its ConfigError can end it. */
const exitedOne = (result: ExecResult): boolean =>
  result.code === 1 && result.signal === undefined && result.failure === undefined;

const countIn = (lines: readonly string[], pattern: RegExp): number =>
  lines.filter((line) => pattern.test(line)).length;

/** The instrumenter's lines as numbers: the files it read and the mutants it made. */
function instrumented(lines: readonly string[]): { files: number; mutants: number }[] {
  return lines.flatMap((line) => {
    const match = INSTRUMENTED.exec(line);
    return match === null ? [] : [{ files: Number(match[1]), mutants: Number(match[2]) }];
  });
}

/** The one instrumenter line, when it is the only one and it read at least one file: what a retry may rest on. */
const soleInstrumented = (
  text: string,
): { readonly files: number; readonly mutants: number } | undefined => {
  const all = instrumented(linesOf(text));
  const made = all.length === 1 ? all[0] : undefined;
  return made !== undefined && made.files > 0 ? made : undefined;
};

/** This failure and no other: exit 1, and the error said once in stdout and by its type in stderr. */
const exactFailure = (result: ExecResult): boolean =>
  exitedOne(result) &&
  countIn(linesOf(result.stdout), NO_TESTS_LINE) === 1 &&
  countIn(linesOf(result.stderr), NO_TESTS_ERROR) >= 1;

/**
 * What a Stryker run that found no tests had to mutate: the mutants the instrumenter made, when this is exactly that
 * failure and the instrumenter said so once, for at least one file. Anything else — a missing, repeated or malformed
 * instrumenter line, another ConfigError, another failure — is undefined, and the run is judged as any failed run is.
 */
export function noRelatedTests(result: ExecResult): { readonly mutants: number } | undefined {
  const made = soleInstrumented(result.stdout);
  return made !== undefined && exactFailure(result) ? { mutants: made.mutants } : undefined;
}

/** How Stryker ended: its exit code, or the signal that ended it. */
const endOf = (result: ExecResult): string =>
  result.signal === undefined ? `exited ${String(result.code)}` : `was ended by ${result.signal}`;

/**
 * The finding for a Stryker run that ended without a report: `stryker exited N: <stderr>`, or the signal that ended
 * it, then the tail of stdout, where Stryker says what went wrong (a dry run, a timeout, the failing test). A slice
 * whose files hold mutants that no test is related to says so first: only a slice of 0 mutants may be run again.
 */
export function strykerFailed(result: ExecResult): RawFinding {
  const out = tail(result.stdout, OUT_LINES);
  const said = out === "" ? "" : `\nstdout (last ${String(OUT_LINES)} lines):\n${out}`;
  const untested = noRelatedTests(result);
  const why =
    untested === undefined || untested.mutants === 0
      ? ""
      : `no related tests for ${String(untested.mutants)} mutants; `;
  return failFinding(
    "stryker",
    "stryker-failed",
    `${why}stryker ${endOf(result)}: ${tail(result.stderr)}${said}`,
  );
}

/** Why a Stryker run has no report to read: it did not start, or it ended badly; undefined when it exited 0. */
export function strykerTrouble(result: ExecResult): RawFinding | undefined {
  const launch = launchFailure("stryker", "stryker", result);
  if (launch !== undefined) {
    return launch;
  }
  return result.code === 0 ? undefined : strykerFailed(result);
}
