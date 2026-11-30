import { describe, expect, it } from "vitest";
import { isReport } from "./report.ts";
const element = { selector: "a#home", pixels: 120, outline: "auto 1px", boxShadow: "none" };
const wellFormed = {
  version: 1,
  exempt: [{ selector: "table", reason: "a data table may scroll sideways" }],
  cells: [
    {
      route: "/",
      width: 1280,
      height: 900,
      reducedMotion: false,
      theme: null,
      status: 200,
      agreed: true,
      focus: {
        returned: true,
        trap: false,
        tabs: 1,
        first: "a#home",
        elements: [element],
      },
      renders: [
        { settled: true, scrollWidth: 1280, clientWidth: 1280, overflow: [] },
        { settled: true, scrollWidth: 1280, clientWidth: 1280, overflow: [] },
      ],
    },
  ],
};
const withFocus = (focus: unknown): unknown => ({
  ...wellFormed,
  cells: [{ ...wellFormed.cells[0], focus }],
});
describe("G3 the render report is read strictly for focus", () => {
  it("accepts a walk with a start, a return and its elements, and a cell whose walk did not run", () => {
    expect(isReport(wellFormed)).toBe(true);
    expect(isReport({ ...wellFormed, cells: [{ ...wellFormed.cells[0], focus: undefined }] })).toBe(
      true,
    );
  });
  it("accepts a trap, which names the element it holds, and a page that reached nothing", () => {
    expect(
      isReport(
        withFocus({
          ...wellFormed.cells[0]?.focus,
          returned: false,
          trap: true,
          trapAt: "button#go",
        }),
      ),
    ).toBe(true);
    expect(
      isReport(withFocus({ returned: false, trap: false, tabs: 0, first: null, elements: [] })),
    ).toBe(true);
  });
  it("rejects a walk with no return flag, a tab count that is not a number, and an element with no pixels", () => {
    expect(isReport(withFocus({ ...wellFormed.cells[0]?.focus, returned: undefined }))).toBe(false);
    expect(isReport(withFocus({ ...wellFormed.cells[0]?.focus, tabs: "1" }))).toBe(false);
    expect(
      isReport(withFocus({ ...wellFormed.cells[0]?.focus, elements: [{ selector: "a" }] })),
    ).toBe(false);
  });
  it("rejects a start that is neither a string nor null, and a trap that names no element", () => {
    expect(isReport(withFocus({ ...wellFormed.cells[0]?.focus, first: 3 }))).toBe(false);
    expect(isReport(withFocus({ ...wellFormed.cells[0]?.focus, trapAt: 7 }))).toBe(false);
  });
});
