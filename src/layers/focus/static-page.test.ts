import { describe, expect, it } from "vitest";
import { judgeFocus } from "./judge.ts";
import { isReport } from "./report.ts";
import type { FocusFacts, FocusReport } from "./types.ts";

function reportWith(facts: FocusFacts): FocusReport {
  return {
    version: 1,
    cells: [{ route: "/", width: 1280, status: 200, agreed: true, focus: facts }],
  };
}

const STATIC_BASE: FocusFacts = {
  returned: false,
  trap: false,
  tabs: 1,
  first: null,
  elements: [],
};

describe("G2 W-45 static page focus validation and judgment", () => {
  it("validates optional interactiveCount as a non-negative integer", () => {
    expect(isReport(reportWith({ ...STATIC_BASE, interactiveCount: 0 }))).toBe(true);
    expect(isReport(reportWith({ ...STATIC_BASE, interactiveCount: 3 }))).toBe(true);
    expect(isReport(reportWith(STATIC_BASE))).toBe(true);
    expect(isReport(reportWith({ ...STATIC_BASE, interactiveCount: -1 }))).toBe(false);
    expect(isReport(reportWith({ ...STATIC_BASE, interactiveCount: 1.5 }))).toBe(false);
    expect(
      isReport({
        version: 1,
        cells: [
          {
            route: "/",
            width: 1280,
            status: 200,
            agreed: true,
            focus: { ...STATIC_BASE, interactiveCount: "0" },
          },
        ],
      }),
    ).toBe(false);
  });

  it("passes vacuously only when first is null and interactiveCount is 0", () => {
    const verdict = judgeFocus(reportWith({ ...STATIC_BASE, interactiveCount: 0 }));
    expect(verdict).toEqual({
      verdict: "pass",
      findings: [],
      note: "no keyboard-reachable controls on page",
    });
  });

  it("fails closed to not-evaluated when interactiveCount is positive or omitted", () => {
    const withControl = judgeFocus(reportWith({ ...STATIC_BASE, interactiveCount: 1 }));
    expect(withControl.verdict).toBe("not-evaluated");
    const omitted = judgeFocus(reportWith(STATIC_BASE));
    expect(omitted.verdict).toBe("not-evaluated");
  });

  it("keeps trap, frame, and closedShadow strictly not-evaluated even when interactiveCount is 0", () => {
    expect(
      judgeFocus(reportWith({ ...STATIC_BASE, interactiveCount: 0, trap: true })).verdict,
    ).toBe("not-evaluated");
    expect(
      judgeFocus(reportWith({ ...STATIC_BASE, interactiveCount: 0, frame: "iframe#ad" })).verdict,
    ).toBe("not-evaluated");
    expect(
      judgeFocus(reportWith({ ...STATIC_BASE, interactiveCount: 0, closedShadow: "div#host" }))
        .verdict,
    ).toBe("not-evaluated");
  });
});
