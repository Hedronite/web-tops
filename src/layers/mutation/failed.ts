import type { ExecResult } from "../../gate/types.ts";
import type { RawFinding } from "../../report/findings.ts";
import { failFinding, launchFailure, tail } from "../hygiene/tooling.ts";

/** The reason of a vacuous run: nothing in scope to mutate. */
export const VACUOUS = "no source file or function is in scope to mutate";

/** How many lines of what Stryker printed a failure quotes: the reason of a dry run is on stdout. */
export const OUT_LINES = 30;

/** Stryker's logger colours each level and name when it writes to a terminal; a piped run still carries them. */
const COLOUR = new RegExp(String.raw`\u001B\[[0-9;]*m`, "gu");

const linesOf = (text: string): string[] =>
  text
    .replace(COLOUR, "")
    .split(/\r?\n/u)
    .map((line) => line.trimEnd());

const isDigit = (char: string | undefined): boolean =>
  char !== undefined && char >= "0" && char <= "9";

/** `hh:mm:ss (` at the start of a line. */
const separatorsOk = (line: string): boolean =>
  line[2] === ":" && line[5] === ":" && line[8] === " " && line[9] === "(";

const clockDigits = (line: string): boolean =>
  [line[0], line[1], line[3], line[4], line[6], line[7]].every(isDigit);

const stamped = (line: string): boolean => separatorsOk(line) && clockDigits(line);

/** Where the stamp ends after its `)`, when every character between is a digit. */
function pidAt(line: string, close: number): number | undefined {
  for (let at = 10; at < close; at += 1) {
    if (!isDigit(line[at])) {
      return undefined;
    }
  }
  return close + 2;
}

/** Where Stryker's logger stamp ends — `hh:mm:ss (pid) ` — or undefined when the line does not start with one. */
function stampEnd(line: string): number | undefined {
  if (!stamped(line)) {
    return undefined;
  }
  const close = line.indexOf(") ");
  if (close < 11) {
    return undefined;
  }
  return pidAt(line, close);
}

/** What a line says after its stamp, or undefined for a line that has none. */
const saidAfterStamp = (line: string): string | undefined => {
  const at = stampEnd(line);
  return at === undefined ? undefined : line.slice(at);
};

/** The instrumenter's line, in words: `INFO Instrumenter Instrumented <files> source file(s) with <n> mutant(s)`. */
const INSTRUMENTED_START = "INFO Instrumenter Instrumented ";
const INSTRUMENTED_MIDDLE = " source file(s) with ";
const INSTRUMENTED_END = " mutant(s)";

/** The two counts as written on an instrumenter line, or undefined when the line is not exactly that line. */
function countedOn(said: string): { readonly files: string; readonly mutants: string } | undefined {
  if (!said.startsWith(INSTRUMENTED_START)) {
    return undefined;
  }
  const rest = said.slice(INSTRUMENTED_START.length);
  const middle = rest.indexOf(INSTRUMENTED_MIDDLE);
  if (middle < 1 || !rest.endsWith(INSTRUMENTED_END)) {
    return undefined;
  }
  return {
    files: rest.slice(0, middle),
    mutants: rest.slice(middle + INSTRUMENTED_MIDDLE.length, rest.length - INSTRUMENTED_END.length),
  };
}

/** The number an all-digit run of characters says, or undefined for anything else. */
function digits(text: string): number | undefined {
  let value = 0;
  for (const char of text) {
    if (!isDigit(char)) {
      return undefined;
    }
    value = value * 10 + (char.charCodeAt(0) - 48);
  }
  return text === "" ? undefined : value;
}

/** The two counts as numbers, or undefined when either run of characters is not a number. */
function countsOf(counted: {
  readonly files: string;
  readonly mutants: string;
}): { readonly files: number; readonly mutants: number } | undefined {
  const files = digits(counted.files);
  const mutants = digits(counted.mutants);
  return files !== undefined && mutants !== undefined ? { files, mutants } : undefined;
}

/** The instrumenter's line as numbers: the files it read and the mutants it made. */
function instrumented(
  line: string,
): { readonly files: number; readonly mutants: number } | undefined {
  const said = saidAfterStamp(line);
  const counted = said === undefined ? undefined : countedOn(said);
  return counted === undefined ? undefined : countsOf(counted);
}

/** The line Stryker's dry run logs when none of the tests it was given ran (its ConfigError, 3-dry-run-executor). */
const NO_TESTS_SAID =
  "ERROR Stryker No tests were executed. Stryker will exit prematurely. Please check your configuration.";

/** The same error as it ends the process: its type and the message, as the one stderr line says it. */
const NO_TESTS_ERROR =
  "ConfigError: No tests were executed. Stryker will exit prematurely. Please check your configuration.";

/** Stryker ended by failing on its own, with no signal and no timeout: the only way its ConfigError can end it. */
const exitedOne = (result: ExecResult): boolean =>
  result.code === 1 && result.signal === undefined && result.failure === undefined;

const countIn = (lines: readonly string[], matches: (line: string) => boolean): number =>
  lines.filter((line) => matches(line)).length;

/** This failure and no other: exit 1, and the error said once in stdout and by its type in stderr. */
const exactFailure = (result: ExecResult): boolean =>
  exitedOne(result) &&
  countIn(linesOf(result.stdout), (line) => saidAfterStamp(line) === NO_TESTS_SAID) === 1 &&
  countIn(linesOf(result.stderr), (line) => line === NO_TESTS_ERROR) >= 1;

/** One line's counts, as a list of at most one: what a line that is not the instrumenter's adds to a flatMap. */
const foundOn = (line: string): readonly { readonly files: number; readonly mutants: number }[] => {
  const found = instrumented(line);
  return found === undefined ? [] : [found];
};

/** The one instrumenter line, when it is the only one and it read at least one file: what a retry may rest on. */
function soleInstrumented(
  text: string,
): { readonly files: number; readonly mutants: number } | undefined {
  const made = linesOf(text).flatMap(foundOn);
  if (made.length !== 1) {
    return undefined;
  }
  const one = made[0];
  return one !== undefined && one.files > 0 ? one : undefined;
}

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
