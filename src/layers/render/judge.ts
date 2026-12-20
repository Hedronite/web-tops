import type { RawFinding } from "../../report/findings.ts";
import type { Verdict } from "../../report/types.ts";
import type { Cell, CellAnswer } from "./types.ts";
/** How a cell reads in a finding: its route, its window, its motion state and its scheme. */
export function describeCell(cell: Cell): string {
  const motion = cell.reducedMotion ? ", reduced motion" : "";
  const theme = cell.theme === undefined ? "" : `, scheme ${cell.theme.id ?? cell.theme.scheme}`;
  return `${cell.route} at ${String(cell.width)}x${String(cell.height)}${motion}${theme}`;
}
const finding = (cell: Cell, verdict: Verdict, rule: string, detail: string): RawFinding => ({
  tool: "webtops",
  rule,
  verdict,
  message: `${describeCell(cell)}: ${detail}`,
});
/** A status that means the page was not served: no answer at all, or an error the server gave. */
const notServed = (status: number): boolean => status === 0 || status >= 400;
/** A route the server did not serve is not the page: judging it would judge an error page. */
export function unserved(cells: readonly Cell[], answers: readonly CellAnswer[]): RawFinding[] {
  return cells.flatMap((cell, index) => {
    const status = answers[index]?.status ?? 0;
    return notServed(status)
      ? [
          finding(
            cell,
            "fail",
            "render-route-not-served",
            `dist/ serves no page (status ${String(status)})`,
          ),
        ]
      : [];
  });
}
/** Two renders of a cell that disagree are not one page: the cell is not evaluated (section 7). */
export function disagreed(cells: readonly Cell[], answers: readonly CellAnswer[]): RawFinding[] {
  return cells.flatMap((cell, index) => {
    const answer = answers[index];
    if (answer === undefined || answer.agreed) return [];
    return [
      finding(
        cell,
        "not-evaluated",
        "render-disagreed",
        answer.reason ?? "its two renders disagree",
      ),
    ];
  });
}
/** One answer per cell, or the cell count the driver returned beside the one asked for. */
export function cellCount(
  cells: readonly Cell[],
  answers: readonly CellAnswer[],
): RawFinding | undefined {
  return cells.length === answers.length
    ? undefined
    : {
        tool: "webtops",
        rule: "render-cell-count",
        verdict: "fail",
        message: `the render driver answered ${String(answers.length)} cells of ${String(cells.length)}`,
      };
}
/** What the rig itself proves: every cell served, settled and rendered twice the same way. */
export function judgeCells(
  cells: readonly Cell[],
  answers: readonly CellAnswer[],
): { readonly verdict: Verdict; readonly findings: readonly RawFinding[] } {
  const findings = [...unserved(cells, answers), ...disagreed(cells, answers)];
  const verdict: Verdict = findings.some((entry) => entry.verdict === "fail")
    ? "fail"
    : findings.length > 0
      ? "not-evaluated"
      : "pass";
  return { verdict, findings };
}
