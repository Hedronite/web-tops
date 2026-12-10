import { contrast, over, parseColor } from "../themes/color.ts";
import type { RawFinding } from "../../report/findings.ts";
import type { ContrastCell, ContrastFacts, ContrastPair, ContrastReport } from "./types.ts";
/** W-42's thresholds (WCAG 1.4.3 and 1.4.11): text, and large text or a UI boundary or ring. */
export const TEXT_MIN = 4.5;
export const LARGE_MIN = 3;
/** The threshold a pair is held to: a ring and any UI boundary are parts, and so is large text. */
export const thresholdOf = (pair: ContrastPair): number =>
  pair.kind !== "text" || pair.large ? LARGE_MIN : TEXT_MIN;
const where = (cell: ContrastCell, pair: ContrastPair): string =>
  `${pair.theme} at ${pair.route} (${String(cell.width)} CSS px), ${pair.selector}`;
/**
 * Whether a measured ratio is under its threshold: WCAG compares the exact ratio, so 4.499 fails 4.5 even though it
 * displays as 4.49. The predicate stands alone so a test can hold the boundary to exact values.
 */
export const belowThreshold = (measured: number, threshold: number): boolean =>
  measured < threshold;
/** A ratio for display: truncated at two decimals, never rounded up, so a failing pair never shows as passing. */
export const displayed = (measured: number): string =>
  (Math.floor(measured * 100) / 100).toFixed(2);
/** A colour with its token beside it when the trace found one: `--ink (rgb(17, 17, 17))`. */
const named = (colour: string, token: string | undefined): string =>
  token === undefined ? colour : `${token} (${colour})`;

const refusal = (cell: ContrastCell, pair: ContrastPair, measured: number): RawFinding => ({
  tool: "webtops",
  rule: "contrast",
  verdict: "refuse",
  message: `${where(cell, pair)}: ${named(pair.foreground, pair.token)} on ${named(pair.background, pair.backgroundToken)} is ${displayed(measured)}:1, under ${thresholdOf(pair).toFixed(1)}:1 (W-42)`,
});
/** The ratio of one pair, or undefined when a colour cannot be parsed: an unreadable colour is unjudged, not a pass. */
export const ratioOf = (pair: ContrastPair): number | undefined => {
  const foreground = parseColor(pair.foreground);
  const background = parseColor(pair.background);
  return foreground === undefined || background === undefined
    ? undefined
    : contrast(over(foreground, background), background);
};
/** What W-42 says about one report: a pass naming its mode, a refusal with every failing pair, or unjudged places. */
export type ContrastReading =
  | {
      readonly verdict: "pass";
      readonly findings: readonly RawFinding[];
      readonly note: string;
      readonly mode: string;
    }
  | {
      readonly verdict: "refuse";
      readonly findings: readonly RawFinding[];
      readonly note: string;
      readonly mode: string;
    }
  | {
      readonly verdict: "not-evaluated";
      readonly findings: readonly RawFinding[];
      readonly reason: string;
    };
/** The cells that carried a contrast block, which are the ones the trace reached. */
/** A cell the trace reached: its contrast block is there by construction, so no reader needs a fallback. */
export type MeasuredCell = ContrastCell & { readonly contrast: ContrastFacts };
/** The cells that carried a trace, and only those. */
export const measured = (report: ContrastReport): readonly MeasuredCell[] =>
  report.cells.filter((cell): cell is MeasuredCell => cell.contrast !== undefined);
const factsOf = (cell: ContrastCell): ContrastFacts | undefined => cell.contrast;
/** Every pair the cells measured, with the cell it came from. */
const allPairs = (
  cells: readonly ContrastCell[],
): readonly (readonly [ContrastCell, ContrastPair])[] =>
  cells.flatMap((cell) => (factsOf(cell)?.pairs ?? []).map((pair) => [cell, pair] as const));
/** The places the trace could not attribute, each named where a person can look. */
const unattributedOf = (cells: readonly ContrastCell[]): readonly string[] =>
  cells.flatMap((cell) =>
    (factsOf(cell)?.unattributed ?? []).map(
      (one) =>
        `${one.theme} at ${one.route} (${String(cell.width)} CSS px), ${one.selector}: ${one.reason}`,
    ),
  );
/** The note a verdict carries: the mode, the pairs measured, and the least ratio among them. */
function noteOf(mode: string, pairs: readonly (readonly [ContrastCell, ContrastPair])[]): string {
  const ratios = pairs.flatMap(([, pair]) => {
    const measuredRatio = ratioOf(pair);
    return measuredRatio === undefined ? [] : [measuredRatio];
  });
  const least = ratios.length === 0 ? "none" : displayed(Math.min(...ratios));
  return `${mode} trace, ${String(pairs.length)} pair(s) across ${String(new Set(pairs.map(([, pair]) => pair.theme)).size)} theme(s), the least ${least}:1`;
}
/** A pair the reader cannot measure, named where it was found. */
const unreadableOf = (cell: ContrastCell, pair: ContrastPair): readonly string[] =>
  ratioOf(pair) === undefined
    ? [
        `${where(cell, pair)}: ${pair.foreground} on ${pair.background} is not a pair the reader can parse`,
      ]
    : [];
/** A pair under its threshold, refused with its measurement. */
const failingOf = (cell: ContrastCell, pair: ContrastPair): readonly RawFinding[] => {
  const measuredRatio = ratioOf(pair);
  return measuredRatio !== undefined && belowThreshold(measuredRatio, thresholdOf(pair))
    ? [refusal(cell, pair, measuredRatio)]
    : [];
};
/**
 * W-42 over the rig's report: every pair holds its threshold in every theme and scheme, in either mode. A colour the
 * trace cannot attribute is not evaluated with its location, and a cell that carried no trace decides nothing.
 */
/** The reason a trace with a place it could not attribute gives, and undefined when every place was attributed. */
function unattributedReason(cells: readonly ContrastCell[]): string | undefined {
  const unattributed = unattributedOf(cells);
  return unattributed.length === 0 ? undefined : `unattributed colour: ${unattributed.join("; ")}`;
}
/** The reason for the pairs the reader cannot parse, when a report passes its ratios but cannot be measured. */
function unreadableReason(
  pairs: readonly (readonly [ContrastCell, ContrastPair])[],
): string | undefined {
  const unreadable = pairs.flatMap(([cell, pair]) => unreadableOf(cell, pair));
  return unreadable.length === 0 ? undefined : unreadable.join("; ");
}
/** A pass, a refusal or an unjudged report: the verdict the note and the mode belong to. */
const settled = (
  cells: readonly ContrastCell[],
  pairs: readonly (readonly [ContrastCell, ContrastPair])[],
  mode: string,
  note: string,
): ContrastReading => {
  const failing = pairs.flatMap(([cell, pair]) => failingOf(cell, pair));
  if (failing.length > 0) return { verdict: "refuse", findings: failing, note, mode };
  const reason = unattributedReason(cells) ?? unreadableReason(pairs);
  return reason === undefined
    ? { verdict: "pass", findings: [], note, mode }
    : { verdict: "not-evaluated", findings: [], reason };
};
/**
 * W-42 over the rig's report: every pair holds its threshold in every theme and scheme, in either mode. A colour the
 * trace cannot attribute is not evaluated with its location, and a cell that carried no trace decides nothing.
 */
export function judgeContrast(report: ContrastReport): ContrastReading {
  const [first, ...rest] = measured(report);
  if (first === undefined) {
    return { verdict: "not-evaluated", findings: [], reason: "no cell carried a contrast trace" };
  }
  const cells = [first, ...rest];
  const pairs = allPairs(cells);
  return settled(cells, pairs, first.contrast.mode, noteOf(first.contrast.mode, pairs));
}
