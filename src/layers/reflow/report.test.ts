import { describe, expect, it } from "vitest";
import { isReport } from "./report.ts";
const wellFormed = {
  version: 1,
  exempt: [{ selector: "table", reason: "a data table may scroll sideways" }],
  cells: [
    {
      route: "/",
      width: 320,
      height: 900,
      reducedMotion: false,
      theme: null,
      status: 200,
      agreed: true,
      renders: [
        { settled: true, scrollWidth: 320, clientWidth: 320, overflow: [] },
        { settled: true, scrollWidth: 320, clientWidth: 320, overflow: [] },
      ],
    },
  ],
};
/** The well-formed report with both of a cell's renders replaced by `render`. */
const withFacts = (render: Record<string, unknown>): unknown => ({
  ...wellFormed,
  cells: [{ ...wellFormed.cells[0], renders: [render, render] }],
});
const overflowing = { settled: true, scrollWidth: 420, clientWidth: 320, overflow: [] };
describe("G2 the render report is read strictly", () => {
  it("accepts the report the rig writes, with or without cells", () => {
    expect(isReport(wellFormed)).toBe(true);
    expect(isReport({ ...wellFormed, cells: [] })).toBe(true);
  });
  it("rejects another version, another shape, one render, and an unreadable non-report", () => {
    expect(isReport({ ...wellFormed, version: 2 })).toBe(false);
    expect(isReport({ version: 1, cells: [] })).toBe(false);
    expect(isReport("not a report")).toBe(false);
    expect(isReport({ ...wellFormed, cells: [{ ...wellFormed.cells[0], renders: [] }] })).toBe(
      false,
    );
  });
  it("rejects a facts row whose numbers or exemption are not what the rig wrote", () => {
    expect(isReport(withFacts({ ...overflowing, scrollWidth: "320" }))).toBe(false);
    expect(
      isReport(
        withFacts({
          ...overflowing,
          overflow: [{ selector: "div.x", right: 400, width: 400, exempt: 3 }],
        }),
      ),
    ).toBe(false);
    expect(
      isReport(
        withFacts({
          ...overflowing,
          overflow: [{ selector: "div.x", right: 400, width: 400, exempt: "table" }],
        }),
      ),
    ).toBe(true);
  });
  it("rejects a cell whose counts are not numbers, and an exemption with no reason", () => {
    expect(isReport({ ...wellFormed, cells: [{ ...wellFormed.cells[0], width: "320" }] })).toBe(
      false,
    );
    expect(isReport({ ...wellFormed, exempt: [{ selector: "table" }] })).toBe(false);
  });
});
