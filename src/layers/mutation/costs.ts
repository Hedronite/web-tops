import { ownValue } from "../../config/own.ts";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseJson, readOutput } from "../hygiene/tooling.ts";
import { isRecord } from "./join.ts";
import { linesOf, parseEntry, type ParsedEntry, type Split } from "./shard.ts";

/**
 * What a mutation shard costs (WEB_TOPS.md section 6.4). Most of it is type checking, and every mutant is type checked,
 * the ones that do not compile included, so a file's figure is the mutants it has per line mutated. The manifest holds
 * those figures; it changes only how the entries are balanced, never a verdict.
 */
export const COSTS_FILE = ".web-tops/mutation-costs.json";

export type Rates = ReadonlyMap<string, number>;

const isFigure = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

const fieldOf = (value: unknown, key: string): unknown =>
  isRecord(value) ? ownValue(value, key) : undefined;

/** The figures of a manifest, or undefined where there is none or any of it cannot be read as a figure. */
export function readRates(text: string | undefined): Rates | undefined {
  const raw = fieldOf(parseJson(text), "mutantsPerLine");
  if (!isRecord(raw)) {
    return undefined;
  }
  const all = Object.entries(raw);
  const good = all.flatMap(([file, rate]) => (isFigure(rate) ? [[file, rate] as const] : []));
  return good.length === all.length ? new Map(good) : undefined;
}

/** The mutants a range is expected to make; undefined for a whole file, or a file the manifest says nothing about. */
function expected(rates: Rates, entry: ParsedEntry): number | undefined {
  const rate = entry.start > 0 ? rates.get(entry.file) : undefined;
  return rate === undefined ? undefined : rate * linesOf(entry);
}

/**
 * How a run's entries are weighed. A manifest that has a figure for none of them, like no manifest at all, leaves the
 * weighing by lines; otherwise an entry without a figure is placed by a hash of its text.
 */
export function splitBy(rates: Rates | undefined): Split {
  return (entries) => {
    if (rates === undefined) {
      return linesOf;
    }
    const weigh = (entry: ParsedEntry): number | undefined => expected(rates, entry);
    return entries.some((text) => weigh(parseEntry(text)) !== undefined) ? weigh : linesOf;
  };
}

/** The weighing of the checkout at `root`, from its committed manifest. */
export const splitOf = (root: string): Split =>
  splitBy(readRates(readOutput(join(root, COSTS_FILE))));

interface Tally {
  mutants: number;
  lines: number;
}

const sizeOf = (value: unknown): number => (Array.isArray(value) ? value.length : 0);

/** The lines one `mutate` entry covers: its range, or every line of the file's source for a whole file. */
function spanOf(entry: ParsedEntry, source: unknown): number {
  if (entry.start > 0) {
    return linesOf(entry);
  }
  return typeof source === "string" ? source.split("\n").length : 0;
}

/** The files a report mutated, each with the lines of its entries. */
function spansOf(report: unknown): Map<string, number> {
  const mutate = fieldOf(fieldOf(report, "config"), "mutate");
  if (!Array.isArray(mutate)) {
    throw new TypeError("not a Stryker report: it has no config.mutate");
  }
  const spans = new Map<string, number>();
  // An exclusion (`!…`) parses as a file no report holds source for, so it adds no line and is left out below.
  for (const entry of mutate.map((text) => parseEntry(String(text)))) {
    const source = fieldOf(fieldOf(fieldOf(report, "files"), entry.file), "source");
    spans.set(entry.file, (spans.get(entry.file) ?? 0) + spanOf(entry, source));
  }
  return spans;
}

function tally(totals: Map<string, Tally>, report: unknown): void {
  for (const [file, lines] of spansOf(report)) {
    const total = totals.get(file) ?? { mutants: 0, lines: 0 };
    total.lines += lines;
    total.mutants += sizeOf(fieldOf(fieldOf(fieldOf(report, "files"), file), "mutants"));
    totals.set(file, total);
  }
}

/** The figures a set of Stryker reports give: for each file, its mutants over its mutated lines, in name order. */
export function ratesFrom(reports: readonly unknown[]): Readonly<Record<string, number>> {
  const totals = new Map<string, Tally>();
  for (const report of reports) {
    tally(totals, report);
  }
  const figures = [...totals]
    .filter(([, total]) => total.lines > 0)
    .sort(([left], [right]) => left.localeCompare(right, "en"))
    .map(
      ([file, total]) => [file, Math.round((total.mutants / total.lines) * 1000) / 1000] as const,
    );
  return Object.fromEntries(figures);
}

/** Every `mutation.json` under `directory`. */
function reportsUnder(directory: string): string[] {
  return readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((path) => path === "mutation.json" || path.endsWith("/mutation.json"))
    .map((path) => join(directory, path));
}

const USAGE =
  "usage: bun src/layers/mutation/write-costs.ts <directory of mutation.json reports> <source>\n";

/**
 * Writes the manifest of `root` from the Stryker reports under a directory (a run's `gate-timing` artifacts), recording
 * where they came from. Returns the exit code.
 */
export function writeCosts(
  argv: readonly string[],
  root: string,
  say: (text: string) => void,
): number {
  const [directory, source] = argv;
  if (argv.length !== 2 || directory === undefined || source === undefined) {
    say(USAGE);
    return 2;
  }
  return writeFrom(directory, source, root, say);
}

function writeFrom(
  directory: string,
  source: string,
  root: string,
  say: (text: string) => void,
): number {
  const paths = reportsUnder(directory);
  if (paths.length === 0) {
    say(`no mutation.json under ${directory}\n`);
    return 1;
  }
  const rates = ratesFrom(paths.map((path) => parseJson(readOutput(path))));
  const target = join(root, COSTS_FILE);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify({ source, mutantsPerLine: rates }, null, 2)}\n`);
  say(
    `${COSTS_FILE}: ${String(Object.keys(rates).length)} files from ${String(paths.length)} reports\n`,
  );
  return 0;
}
