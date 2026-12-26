import type { RawFinding } from "../../report/findings.ts";
import type { FocusCell, FocusElement, FocusFacts, FocusReport } from "./types.ts";
/** Pixels that must change for a focus indicator to count: a ring is many, and a caret or a repaint is none. */
export const FOCUS_DIFF_MIN = 8;
/**
 * What the reader says about W-45: a pass that names how much it measured, a refusal with its places, or a reason it
 * could not judge. A pass never comes back without its measurement, and a not-evaluated never without its reason.
 */
export type FocusReading =
  | { readonly verdict: "pass"; readonly findings: readonly RawFinding[]; readonly note: string }
  | { readonly verdict: "refuse"; readonly findings: readonly RawFinding[] }
  | {
      readonly verdict: "not-evaluated";
      readonly findings: readonly RawFinding[];
      readonly reason: string;
    };
/** A cell the walk should have covered: no reduce emulated, and no theme. */
const plain = (cell: FocusCell): boolean =>
  cell.reducedMotion === false && (cell.theme ?? null) === null;
const walkable = (cell: FocusCell): boolean => cell.focus !== undefined;
/** The cells the rig walked, one per route and width; a cell without a walk (reduce, a theme) says nothing of focus. */
const walked = (report: FocusReport): readonly FocusCell[] => report.cells.filter(walkable);
const where = (cell: FocusCell): string => `${cell.route} at ${String(cell.width)} CSS px`;
const refusal = (cell: FocusCell, element: FocusElement): RawFinding => ({
  tool: "webtops",
  rule: "visible-focus",
  verdict: "refuse",
  message: `${where(cell)}: ${element.selector} shows no visible focus indicator (${String(element.pixels)} px changed; computed outline ${element.outline}, box-shadow ${element.boxShadow})`,
});
/** An element that does not change on focus is a place W-45 refuses, at the selector that names it. */
/** The one element whose pixels say nothing: a trap's held element, which the walk filters by its own index. */
const unmeasured = (cell: FocusCell): ((element: FocusElement) => boolean) => {
  const facts = cell.focus;
  const held = facts?.trap === true ? facts.trapIndex : undefined;
  return (element) => element.index !== held;
};
const breaks = (cell: FocusCell): readonly RawFinding[] =>
  (cell.focus?.elements ?? [])
    .filter(unmeasured(cell))
    .filter((element) => element.pixels < FOCUS_DIFF_MIN)
    .map((element) => refusal(cell, element));
const trapped = (cell: FocusCell, facts: FocusFacts): string =>
  `${where(cell)}: focus stayed on ${facts.trapAt ?? "one element"} across two tabs, so the tab order was not walked`;
const reachedNothing = (cell: FocusCell): string =>
  `${where(cell)}: the keyboard reached no element`;
const didNotReturn = (cell: FocusCell, facts: FocusFacts): string =>
  `${where(cell)}: the walk did not return to ${String(facts.first)} in ${String(facts.tabs)} tabs`;
/** A walk that ended early: at a trap, at nothing reachable, or without coming back to its start. */
/** A walk that met a frame: its content is not walked, so the cell decides nothing (WEB_TOPS.md section 7). */
const metFrame = (cell: FocusCell, facts: FocusFacts): string =>
  `${where(cell)}: focus entered ${String(facts.frame)}; content inside frames is not walked`;
/** Why the walk stopped early: at a frame, at a trap, at nothing reachable, or without coming back to its start. */
/** A blur the element refused: focus did not come back, so the walk cannot measure it fairly. */
const lostRefocus = (cell: FocusCell, facts: FocusFacts): string =>
  `${where(cell)}: refocus did not return to ${String(facts.refocusLost)}`;
/** Focus went to the body with the document still focused: the tab order was left, not wrapped. */
const leftTabOrder = (cell: FocusCell, facts: FocusFacts): string =>
  `${where(cell)}: focus left the tab order after ${String(facts.orphanedAfter)}`;
const stopped = (cell: FocusCell, facts: FocusFacts): string | undefined => {
  if (facts.frame !== undefined) return metFrame(cell, facts);
  if (facts.closedShadow !== undefined) return closedShadow(cell, facts.closedShadow);
  return endedEarly(cell, facts);
};
/** The endings that are not about a frame or a closed root: a refused refocus, a left tab order, or the walk itself. */
const endedEarly = (cell: FocusCell, facts: FocusFacts): string | undefined => {
  if (facts.refocusLost !== undefined) return lostRefocus(cell, facts);
  if (facts.orphanedAfter !== undefined) return leftTabOrder(cell, facts);
  return untrapped(cell, facts);
};
/** Focus sat on a shadow host whose root is closed: the element inside cannot be read, so nothing is decided. */
const closedShadow = (cell: FocusCell, host: string): string =>
  `${where(cell)}: focus is inside a closed shadow root of ${host}`;
/** A walk that met no frame: a return decides nothing, and the other endings say why. */
const emptyEnding = (cell: FocusCell, facts: FocusFacts): string | undefined =>
  facts.interactiveCount === 0 ? undefined : reachedNothing(cell);

function untrapped(cell: FocusCell, facts: FocusFacts): string | undefined {
  if (facts.returned) return undefined;
  if (facts.trap) return trapped(cell, facts);
  return facts.first === null ? emptyEnding(cell, facts) : didNotReturn(cell, facts);
}
/** The indicator W-45 measured the least: the note says how much, so a pass is not a bare word. */
function noteOf(cells: readonly FocusCell[]): string {
  const pixels = cells.flatMap((cell) => (cell.focus?.elements ?? []).map((one) => one.pixels));
  return pixels.length === 0
    ? "no keyboard-reachable controls on page"
    : `${String(pixels.length)} keyboard-reachable element(s), the least indicator ${String(Math.min(...pixels))} px`;
}
/**
 * W-45 over the rig's report: every element the keyboard reaches must change visibly when it is focused, which the walk
 * measures as a pixel difference of its region. A traversal that traps, or that reaches nothing, is not evaluated, and
 * the computed style in each finding explains the pixels; it never decides them.
 */
export function judgeFocus(report: FocusReport): FocusReading {
  const cells = walked(report);
  // A break the walk measured refuses, whatever ended the walk; a frame or a trap only decides when nothing broke.
  const findings = cells.flatMap(breaks);
  if (findings.length > 0) return { verdict: "refuse", findings };
  const unjudgeable = [
    ...missingBlocks(report),
    ...failedWalks(cells),
    ...blockedCarets(cells),
    ...cells.flatMap((cell) => unjudged(cell) ?? []),
  ];
  if (unjudgeable.length > 0) {
    return { verdict: "not-evaluated", findings: [], reason: unjudgeable.join("; ") };
  }
  // No block and no reason left: either the rig walked nothing at all, or every walked element held.
  return cells.length === 0
    ? { verdict: "not-evaluated", findings: [], reason: "no cell was walked with the keyboard" }
    : { verdict: "pass", findings: [], note: noteOf(cells) };
}
/** The plain cells the walk gave no block at all: a missing walk is never a pass. */
function missingBlocks(report: FocusReport): readonly string[] {
  return report.cells
    .filter((cell) => plain(cell) && cell.focus === undefined)
    .map(
      (cell) =>
        `${cell.route} at ${String(cell.width)} CSS px: the walk produced no block, so nothing was judged`,
    );
}
/** The elements whose own inline `!important` caret-color could not be hidden: they were not judged. */
function blockedCarets(cells: readonly FocusCell[]): readonly string[] {
  return cells.flatMap((cell) =>
    (cell.focus?.caretBlocked ?? []).map(
      (path) => `${where(cell)}: the caret could not be hidden on ${path}`,
    ),
  );
}
/** The walks that threw: their own message rides along, so a failure is never a settle timeout in disguise. */
function failedWalks(cells: readonly FocusCell[]): readonly string[] {
  return cells.flatMap((cell) =>
    cell.focus?.walkFailed === undefined
      ? []
      : [`${where(cell)}: focus walk failed: ${cell.focus.walkFailed}`],
  );
}
/** The reason a walk that met a frame, a trap or nothing ended early gives, when nothing broke. */
function unjudged(cell: FocusCell): string | undefined {
  const facts = cell.focus;
  return facts === undefined ? undefined : stopped(cell, facts);
}
