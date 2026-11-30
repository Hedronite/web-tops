import { describe, expect, it } from "vitest";
import { judgeReflow } from "./judge.ts";
import type { ExemptEntry, OverflowRow, RenderCell, RenderFacts, RenderReport } from "./types.ts";
const facts = (over: Partial<RenderFacts> = {}): RenderFacts => ({
  settled: true,
  scrollWidth: 320,
  clientWidth: 320,
  overflow: [],
  ...over,
});
const cell = (route: string, width: number, over: Partial<RenderCell> = {}): RenderCell => ({
  route,
  width,
  status: 200,
  agreed: true,
  renders: [facts(), facts()],
  ...over,
});
const table: ExemptEntry = { selector: "table", reason: "a data table may scroll sideways" };
const report = (
  cells: readonly RenderCell[],
  exempt: readonly ExemptEntry[] = [table],
): RenderReport => ({
  version: 1,
  exempt,
  cells,
});
const wide = (right: number, exempt: string | null): OverflowRow => ({
  selector: exempt === null ? "div.gallery" : "table#prices",
  right,
  width: right,
  exempt,
});
describe("G2 W-46 reflow", () => {
  it("passes a 320 px cell that fits the viewport", () => {
    expect(judgeReflow(report([cell("/", 320)]))).toEqual({ verdict: "pass", findings: [] });
  });
  it("refuses a 400 px block at 320 px, naming the element and how far past it reaches", () => {
    const overflow = [wide(420, null)];
    const scrolling = facts({ scrollWidth: 420, overflow });
    const judged = judgeReflow(
      report([cell("/pricing/", 320, { renders: [scrolling, scrolling] })]),
    );
    expect(judged.verdict).toBe("refuse");
    expect(judged.findings).toEqual([
      {
        tool: "webtops",
        rule: "no-horizontal-scroll",
        verdict: "refuse",
        message: "/pricing/ at 320 CSS px: div.gallery reaches 420 px (100 px past the viewport)",
      },
    ]);
  });
  it("passes a cell that scrolls only through an exempt table, and names the exemption and its reason", () => {
    const overflow = [wide(420, "table")];
    const scrolling = facts({ scrollWidth: 420, overflow });
    const judged = judgeReflow(
      report([cell("/pricing/", 320, { renders: [scrolling, scrolling] })]),
    );
    expect(judged.verdict).toBe("pass");
    expect(judged.note).toBe(
      "exempt at 320 CSS px: /pricing/: table#prices as table (a data table may scroll sideways)",
    );
  });
  it("refuses a cell that scrolls with nothing accounting for it, and one whose offenders are not all exempt", () => {
    const unexplained = facts({ scrollWidth: 420 });
    expect(
      judgeReflow(report([cell("/", 320, { renders: [unexplained, unexplained] })])).findings[0]
        ?.message,
    ).toContain("no element accounts for it");
    const mixed = facts({ scrollWidth: 420, overflow: [wide(420, "table"), wide(430, null)] });
    expect(
      judgeReflow(report([cell("/", 320, { renders: [mixed, mixed] })])).findings[0]?.message,
    ).toContain("div.gallery reaches 430 px");
  });
  it("judges only the 320 px cells: a wide cell that scrolls decides nothing", () => {
    const scrolling = facts({ scrollWidth: 1400, clientWidth: 1280, overflow: [wide(1400, null)] });
    const judged = judgeReflow(
      report([cell("/", 1280, { renders: [scrolling, scrolling] }), cell("/", 320)]),
    );
    expect(judged.verdict).toBe("pass");
  });
  it("is not evaluated with no 320 px cell, with a cell that did not settle, and with one the server refused", () => {
    expect(judgeReflow(report([cell("/", 1280)]))).toEqual({
      verdict: "not-evaluated",
      findings: [],
      reason: "no cell was rendered at 320 CSS px",
    });
    expect(judgeReflow(report([cell("/", 320, { agreed: false })]))).toMatchObject({
      verdict: "not-evaluated",
      reason: "no 320 px cell could be judged: / (status 200, two renders disagree)",
    });
    expect(judgeReflow(report([cell("/", 320, { status: 404 })]))).toMatchObject({
      verdict: "not-evaluated",
      reason: "no 320 px cell could be judged: / (status 404)",
    });
  });
});
