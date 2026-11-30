import { describe, expect, it } from "vitest";
import { judgeReflow } from "./judge.ts";
import type { ReflowReading } from "./judge.ts";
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
const wide = (right: number, exempt: string | null, selector?: string): OverflowRow => ({
  selector: selector ?? (exempt === null ? "div.gallery" : `table#${exempt}`),
  right,
  width: right,
  exempt,
});
const scrolled = (over: readonly OverflowRow[], width = 420): RenderFacts =>
  facts({ scrollWidth: width, overflow: over });
/** A cell whose two renders both scrolled the same way. */
const broken = (route: string, over: readonly OverflowRow[], width?: number): RenderCell =>
  cell(route, 320, { renders: [scrolled(over, width), scrolled(over, width)] });
const reasonOf = (reading: ReflowReading): string =>
  reading.verdict === "not-evaluated" ? reading.reason : "";
const noteOf = (reading: ReflowReading): string => (reading.verdict === "pass" ? reading.note : "");
describe("G2 W-46 reflow", () => {
  it("passes a 320 px cell that fits the viewport, with one pixel of rounding allowed", () => {
    expect(judgeReflow(report([cell("/", 320)]))).toEqual({
      verdict: "pass",
      findings: [],
      note: "1 cell(s) at 320 CSS px fit the viewport",
    });
    // Exactly the tolerance is the browser's rounding, not a scroll: it fits, and the note says what fitted.
    const rounding = judgeReflow(
      report([
        cell("/", 320, { renders: [facts({ scrollWidth: 321 }), facts({ scrollWidth: 321 })] }),
      ]),
    );
    expect(noteOf(rounding)).toBe("1 cell(s) at 320 CSS px fit the viewport");
  });
  it("refuses a 400 px block at 320 px, naming the element and how far past it reaches", () => {
    const judged = judgeReflow(report([broken("/pricing/", [wide(420, null)])]));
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
    const judged = judgeReflow(report([broken("/pricing/", [wide(420, "table")])]));
    expect(judged.verdict).toBe("pass");
    expect(noteOf(judged)).toBe(
      "exempt at 320 CSS px: /pricing/: table#table as table (a data table may scroll sideways)",
    );
  });
  it("names two exemptions apart, and counts the ones past the third", () => {
    const two = [wide(420, "table", "table#prices"), wide(400, "pre", "pre#snippet")];
    const exempt: readonly ExemptEntry[] = [
      { selector: "table", reason: "a data table may scroll sideways" },
      { selector: "pre", reason: "code keeps its line breaks" },
    ];
    expect(noteOf(judgeReflow(report([broken("/", two)], exempt)))).toBe(
      "exempt at 320 CSS px: /: table#prices as table (a data table may scroll sideways), pre#snippet as pre (code keeps its line breaks)",
    );
    const four = [
      wide(420, "table", "table#one"),
      wide(410, "table", "table#two"),
      wide(400, "table", "table#three"),
      wide(390, "table", "table#four"),
    ];
    const reason = "(a data table may scroll sideways)";
    expect(noteOf(judgeReflow(report([broken("/", four)])))).toBe(
      `exempt at 320 CSS px: /: table#one as table ${reason}, table#two as table ${reason}, table#three as table ${reason}, and 1 more`,
    );
    const three = [
      wide(420, "table", "table#one"),
      wide(410, "table", "table#two"),
      wide(400, "table", "table#three"),
    ];
    expect(noteOf(judgeReflow(report([broken("/", three)])))).not.toContain("more");
    // An exempt selector the project declared no reason for is named as exempt, which is all the report knows.
    const unexplained = [wide(420, ".map", "div.map")];
    expect(noteOf(judgeReflow(report([broken("/", unexplained)], [])))).toBe(
      "exempt at 320 CSS px: /: div.map as .map (exempt)",
    );
  });
  it("names an element once, however many rows it overflows in", () => {
    const rows = [wide(420, "table", "table#prices"), wide(419, "table", "table#prices")];
    expect(noteOf(judgeReflow(report([broken("/", rows)])))).toBe(
      "exempt at 320 CSS px: /: table#prices as table (a data table may scroll sideways)",
    );
  });
  it("joins the exemptions of two cells with a semicolon", () => {
    const judged = judgeReflow(
      report([
        broken("/", [wide(420, "table", "table#a")]),
        broken("/docs/", [wide(420, "table", "table#b")]),
      ]),
    );
    expect(noteOf(judged)).toBe(
      "exempt at 320 CSS px: /: table#a as table (a data table may scroll sideways); /docs/: table#b as table (a data table may scroll sideways)",
    );
  });
  it("refuses a cell that scrolls with nothing accounting for it, and one whose offenders are not all exempt", () => {
    expect(judgeReflow(report([broken("/", [], 420)])).findings[0]?.message).toContain(
      "no element accounts for it",
    );
    const mixed = [wide(420, "table"), wide(430, null)];
    expect(judgeReflow(report([broken("/", mixed)])).findings[0]?.message).toContain(
      "div.gallery reaches 430 px",
    );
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
    expect(judgeReflow(report([cell("/", 320, { status: 400 })]))).toMatchObject({
      verdict: "not-evaluated",
      reason: "no 320 px cell could be judged: / (status 400)",
    });
  });
  it("joins the reasons of two unjudged cells with a comma", () => {
    const judged = judgeReflow(
      report([cell("/", 320, { status: 404 }), cell("/docs/", 320, { agreed: false })]),
    );
    expect(reasonOf(judged)).toBe(
      "no 320 px cell could be judged: / (status 404), /docs/ (status 200, two renders disagree)",
    );
  });
});
