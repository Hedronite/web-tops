import type { RawFinding } from "../../report/findings.ts";
import type { Verdict } from "../../report/types.ts";
import type { FocusCell, FocusElement, FocusFacts, FocusReport } from "./types.ts";
/** Pixels that must change for a focus indicator to count: a ring is many, and a caret or a repaint is none. */
export const FOCUS_DIFF_MIN = 8;
/** What the reader says about W-45: a verdict, the places that break it, a reason when it could not judge, and notes. */
export interface FocusReading {
  readonly verdict: Verdict;
  readonly findings: readonly RawFinding[];
  readonly reason?: string;
  readonly note?: string;
}
const walkable = (cell: FocusCell): boolean => cell.focus !== undefined;
/** The cells the rig walked, one per route and width; a cell without a walk (reduce, a theme) says nothing of focus. */
const walked = (report: FocusReport): readonly FocusCell[] => report.cells.filter(walkable);
const refusal = (cell: FocusCell, element: FocusElement): RawFinding => ({
  tool: "webtops",
  rule: "visible-focus",
  verdict: "refuse",
  message: `${cell.route} at ${String(cell.width)} CSS px: ${element.selector} shows no visible focus indicator (${String(element.pixels)} px changed; computed outline ${element.outline}, box-shadow ${element.boxShadow})`,
});
/** An element that does not change on focus is a place W-45 refuses, at the selector that names it. */
const breaks = (cell: FocusCell): readonly RawFinding[] =>
  (cell.focus?.elements ?? [])
    .filter((element) => element.pixels < FOCUS_DIFF_MIN)
    .map((element) => refusal(cell, element));
const where = (cell: FocusCell): string => `${cell.route} at ${String(cell.width)} CSS px`;
const trapped = (cell: FocusCell, facts: FocusFacts): string =>
  `${where(cell)}: focus stayed on ${facts.trapAt ?? "one element"} across two tabs, so the tab order was not walked`;
const reachedNothing = (cell: FocusCell): string =>
  `${where(cell)}: the keyboard reached no element`;
const didNotReturn = (cell: FocusCell, facts: FocusFacts): string =>
  `${where(cell)}: the walk did not return to ${String(facts.first)} in ${String(facts.tabs)} tabs`;
/** A walk that ended early: at a trap, at nothing reachable, or without coming back to its start. */
const stopped = (cell: FocusCell, facts: FocusFacts): string | undefined => {
  if (facts.returned) return undefined;
  if (facts.trap) return trapped(cell, facts);
  return facts.first === null ? reachedNothing(cell) : didNotReturn(cell, facts);
};
/** A trap, or a page the keyboard reached nothing on, decides nothing: the walk is the evidence, and it is missing. */
function unjudged(cell: FocusCell): string | undefined {
  const facts = cell.focus;
  return facts === undefined ? undefined : stopped(cell, facts);
}
/** The indicator W-45 measured the least: the note says how much, so a pass is not a bare word. */
const noteOf = (cells: readonly FocusCell[]): string | undefined => {
  const pixels = cells.flatMap((cell) => (cell.focus?.elements ?? []).map((one) => one.pixels));
  if (pixels.length === 0) return undefined;
  return `${String(pixels.length)} keyboard-reachable element(s), the least indicator ${String(Math.min(...pixels))} px`;
};
/** A pass that says how much it measured, so the law's line is not a bare word. */
function passed(cells: readonly FocusCell[]): FocusReading {
  const note = noteOf(cells);
  return note === undefined
    ? { verdict: "pass", findings: [] }
    : { verdict: "pass", findings: [], note };
}
/**
 * W-45 over the rig's report: every element the keyboard reaches must change visibly when it is focused, which the walk
 * measures as a pixel difference of its region. A traversal that traps, or that reaches nothing, is not evaluated, and
 * the computed style in each finding explains the pixels; it never decides them.
 */
export function judgeFocus(report: FocusReport): FocusReading {
  const cells = walked(report);
  if (cells.length === 0) {
    return {
      verdict: "not-evaluated",
      findings: [],
      reason: "no cell was walked with the keyboard",
    };
  }
  const unjudgeable = cells.flatMap((cell) => unjudged(cell) ?? []);
  if (unjudgeable.length > 0) {
    return { verdict: "not-evaluated", findings: [], reason: unjudgeable.join("; ") };
  }
  const findings = cells.flatMap(breaks);
  if (findings.length > 0) return { verdict: "refuse", findings };
  return passed(cells);
}
