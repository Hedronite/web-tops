import { describe, expect, it } from "vitest";
import { cellCount, describeCell, disagreed, judgeCells, unserved } from "./judge.ts";
import type { Cell, CellAnswer } from "./types.ts";
const cell: Cell = { route: "/docs/", width: 320, height: 900, reducedMotion: true };
const themed: Cell = {
  route: "/",
  width: 1280,
  height: 900,
  reducedMotion: false,
  theme: { mechanism: "attribute", name: "data-theme", scheme: "dark" },
};
const agreed: CellAnswer = { status: 200, agreed: true };
describe("G1 the render judge", () => {
  it("names a cell by its route, window, motion state and scheme", () => {
    expect(describeCell(cell)).toBe("/docs/ at 320x900, reduced motion");
    expect(describeCell(themed)).toBe("/ at 1280x900, scheme dark");
  });
  it("fails a route the server did not serve, by status and by total failure", () => {
    const findings = unserved(
      [cell, themed],
      [
        { status: 404, agreed: true },
        { status: 0, agreed: false },
      ],
    );
    expect(findings.map((entry) => entry.rule)).toEqual([
      "render-route-not-served",
      "render-route-not-served",
    ]);
    expect(findings.every((entry) => entry.verdict === "fail")).toBe(true);
    expect(findings[0]?.message).toContain("/docs/ at 320x900, reduced motion");
    expect(findings[1]?.message).toContain("status 0");
  });
  it("does not evaluate a cell whose two renders disagree, and carries the driver's reason", () => {
    const findings = disagreed(
      [cell, themed],
      [{ status: 200, agreed: false, reason: "layout 1 vs 2" }, agreed],
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.verdict).toBe("not-evaluated");
    expect(findings[0]?.rule).toBe("render-disagreed");
    expect(findings[0]?.message).toBe("/docs/ at 320x900, reduced motion: layout 1 vs 2");
  });
  it("counts 400 itself as not served, and gives an answer with no reason the reader's own words", () => {
    expect(unserved([cell], [{ status: 400, agreed: true }]).map((entry) => entry.verdict)).toEqual(
      ["fail"],
    );
    expect(disagreed([cell], [{ status: 200, agreed: false }])[0]?.message).toBe(
      "/docs/ at 320x900, reduced motion: its two renders disagree",
    );
  });
  it("fails an answer count that is not the matrix's", () => {
    expect(cellCount([cell, themed], [agreed])).toEqual({
      tool: "webtops",
      rule: "render-cell-count",
      verdict: "fail",
      message: "the render driver answered 1 cells of 2",
    });
    expect(cellCount([cell], [agreed])).toBeUndefined();
  });
  it("passes only when every cell was served and both of its renders agree", () => {
    expect(judgeCells([cell], [agreed])).toEqual({ verdict: "pass", findings: [] });
    expect(judgeCells([cell], [{ status: 200, agreed: false }]).verdict).toBe("not-evaluated");
    expect(judgeCells([cell], [{ status: 500, agreed: true }]).verdict).toBe("fail");
  });
});
