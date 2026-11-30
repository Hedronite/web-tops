import type { RawFinding } from "../../report/findings.ts";
import type { Verdict } from "../../report/types.ts";
import type { OverflowRow, RenderCell, RenderReport } from "./types.ts";
/** The width W-46 is judged at (WEB_TOPS.md section 7). */
export const REFLOW_WIDTH = 320;
/** One pixel of rounding is the browser's, not the page's. */
export const TOLERANCE = 1;
/** How many exempt elements a pass names before it says how many more there are. */
const NAMED = 3;
/** What the reader says about W-46: a verdict, the places that break it, and the exemptions it named. */
export interface ReflowReading {
  readonly verdict: Verdict;
  readonly findings: readonly RawFinding[];
  readonly reason?: string;
  readonly note?: string;
}
const sideways = (cell: RenderCell): number =>
  cell.renders.reduce(
    (worst, render) => Math.max(worst, render.scrollWidth - render.clientWidth),
    0,
  );
const overflowRows = (cell: RenderCell): readonly OverflowRow[] => cell.renders[0]?.overflow ?? [];
const offenders = (cell: RenderCell): readonly OverflowRow[] =>
  overflowRows(cell).filter((row) => row.exempt === null);
const refusal = (cell: RenderCell, message: string): RawFinding => ({
  tool: "webtops",
  rule: "no-horizontal-scroll",
  verdict: "refuse",
  message: `${cell.route} at ${String(REFLOW_WIDTH)} CSS px: ${message}`,
});
/** The cell scrolls only through elements a declared selector covers: content that may, by the law, scroll. */
const onlyExempt = (cell: RenderCell): boolean =>
  overflowRows(cell).length > 0 && offenders(cell).length === 0;
/**
 * A cell that scrolls sideways with nothing answering for it is refused: the page moved and no element explains it. A
 * cell whose every overflowing element is exempt is not broken, and exemptionOf names them.
 */
function breakOf(cell: RenderCell): readonly RawFinding[] {
  const over = sideways(cell);
  if (over <= TOLERANCE || onlyExempt(cell)) return [];
  const widest = offenders(cell)[0];
  return widest === undefined
    ? [refusal(cell, `scrolls sideways by ${String(over)} px, and no element accounts for it`)]
    : [
        refusal(
          cell,
          `${widest.selector} reaches ${String(widest.right)} px (${String(over)} px past the viewport)`,
        ),
      ];
}
const moreOf = (count: number): string =>
  count > NAMED ? `, and ${String(count - NAMED)} more` : "";
/** A cell that scrolls only through exempt content passes, and the pass names what it exempted. */
function exemptionOf(cell: RenderCell, reasons: ReadonlyMap<string, string>): string | undefined {
  if (sideways(cell) <= TOLERANCE) return undefined;
  const distinct = [
    ...new Map(overflowRows(cell).map((row) => [row.selector, row.exempt])).entries(),
  ];
  const named = distinct
    .slice(0, NAMED)
    .map(
      ([selector, exempt]) =>
        `${selector} as ${String(exempt)} (${reasons.get(String(exempt)) ?? "exempt"})`,
    );
  return `${cell.route}: ${named.join(", ")}${moreOf(distinct.length)}`;
}
/** The reason a selector was declared with, by selector: the protocol's defaults carry theirs in the report. */
const reasonsOf = (report: RenderReport): ReadonlyMap<string, string> =>
  new Map(report.exempt.map((entry) => [entry.selector, entry.reason]));
const unjudgeable = (cells: readonly RenderCell[]): readonly string[] =>
  cells
    .filter((cell) => cell.status >= 400 || !cell.agreed)
    .map(
      (cell) =>
        `${cell.route} (status ${String(cell.status)}${cell.agreed ? "" : ", two renders disagree"})`,
    );
function judged(cells: readonly RenderCell[], report: RenderReport): ReflowReading {
  const breaks = cells.flatMap(breakOf);
  if (breaks.length > 0) return { verdict: "refuse", findings: breaks };
  const reasons = reasonsOf(report);
  const named = cells.flatMap((cell) => exemptionOf(cell, reasons) ?? []);
  return named.length === 0
    ? { verdict: "pass", findings: [] }
    : { verdict: "pass", findings: [], note: `exempt at 320 CSS px: ${named.join("; ")}` };
}
/**
 * W-46 over one render report: every cell at 320 CSS px must fit the viewport, and only declared content (a table, code,
 * a map) may scroll sideways, each exemption named (WEB_TOPS.md sections 7 and 8.2). A cell that did not render twice
 * the same way decides nothing: the law is then not evaluated, never passed.
 */
export function judgeReflow(report: RenderReport): ReflowReading {
  const cells = report.cells.filter((cell) => cell.width === REFLOW_WIDTH);
  if (cells.length === 0) {
    return { verdict: "not-evaluated", findings: [], reason: "no cell was rendered at 320 CSS px" };
  }
  const skipped = unjudgeable(cells);
  return skipped.length === 0
    ? judged(cells, report)
    : {
        verdict: "not-evaluated",
        findings: [],
        reason: `no 320 px cell could be judged: ${skipped.join(", ")}`,
      };
}
