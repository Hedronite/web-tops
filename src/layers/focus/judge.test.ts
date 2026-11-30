import { describe, expect, it } from "vitest";
import { FOCUS_DIFF_MIN, judgeFocus } from "./judge.ts";
import type { FocusCell, FocusElement, FocusFacts, FocusReport } from "./types.ts";
const element = (selector: string, over: Partial<FocusElement> = {}): FocusElement => ({
  selector,
  pixels: 120,
  outline: "auto 1px",
  boxShadow: "none",
  ...over,
});
const facts = (over: Partial<FocusFacts> = {}): FocusFacts => ({
  returned: true,
  trap: false,
  tabs: 2,
  first: "a#home",
  elements: [element("a#home"), element("button#go")],
  ...over,
});
const cell = (over: Partial<FocusCell> = {}): FocusCell => ({
  route: "/",
  width: 1280,
  status: 200,
  agreed: true,
  focus: facts(),
  ...over,
});
const report = (cells: readonly FocusCell[]): FocusReport => ({ version: 1, cells });
/** A cell the walk did not cover: a reduce or themed render, which says nothing of focus. */
const unwalked = (over: Partial<FocusCell> = {}): FocusCell => ({
  route: "/",
  width: 1280,
  status: 200,
  agreed: true,
  ...over,
});
describe("G3 W-45 focus", () => {
  it("passes a page whose every keyboard-reachable element changes visibly, and says how little it measured", () => {
    const judged = judgeFocus(report([cell()]));
    expect(judged.verdict).toBe("pass");
    expect(judged.note).toBe("2 keyboard-reachable element(s), the least indicator 120 px");
  });
  it("refuses an element with no visible change, at its selector, and keeps the computed style as explanation only", () => {
    const bare = element("button#go", { pixels: 0, outline: "none 0px", boxShadow: "none" });
    const judged = judgeFocus(
      report([cell({ focus: facts({ elements: [element("a#home"), bare] }) })]),
    );
    expect(judged.verdict).toBe("refuse");
    expect(judged.findings).toEqual([
      {
        tool: "webtops",
        rule: "visible-focus",
        verdict: "refuse",
        message:
          "/ at 1280 CSS px: button#go shows no visible focus indicator (0 px changed; computed outline none 0px, box-shadow none)",
      },
    ]);
  });
  it("counts a change under the threshold as none, and one at the threshold as an indicator", () => {
    const faint = element("button#go", { pixels: FOCUS_DIFF_MIN - 1 });
    const enough = element("button#go", { pixels: FOCUS_DIFF_MIN });
    const one = (only: FocusElement): FocusCell => cell({ focus: facts({ elements: [only] }) });
    expect(judgeFocus(report([one(faint)])).verdict).toBe("refuse");
    expect(judgeFocus(report([one(enough)])).verdict).toBe("pass");
  });
  it("does not evaluate a trap, a page the keyboard reached nothing on, or a walk that did not return", () => {
    const trapped = judgeFocus(
      report([cell({ focus: facts({ returned: false, trap: true, trapAt: "button#go" }) })]),
    );
    expect(trapped).toMatchObject({ verdict: "not-evaluated" });
    expect(trapped.reason).toContain("focus stayed on button#go across two tabs");
    const empty = judgeFocus(
      report([cell({ focus: facts({ returned: false, first: null, elements: [], tabs: 0 }) })]),
    );
    expect(empty.reason).toContain("the keyboard reached no element");
    const wandered = judgeFocus(
      report([cell({ focus: facts({ returned: false, first: "a#home", tabs: 3 }) })]),
    );
    expect(wandered.reason).toContain("did not return to a#home in 3 tabs");
  });
  it("judges every walked cell and skips one the walk did not cover (a reduce or themed render)", () => {
    const judged = judgeFocus(
      report([
        cell({ route: "/", width: 320 }),
        cell({ route: "/about/", width: 320 }),
        unwalked({ route: "/", width: 1280 }),
      ]),
    );
    expect(judged.verdict).toBe("pass");
    expect(judged.note).toContain("4 keyboard-reachable element(s)");
    const oneBad = judgeFocus(
      report([
        cell({ route: "/", width: 320 }),
        cell({
          route: "/about/",
          width: 320,
          focus: facts({ elements: [element("a#home"), element("button#go", { pixels: 0 })] }),
        }),
      ]),
    );
    expect(oneBad.verdict).toBe("refuse");
    expect(oneBad.findings[0]?.message).toContain("/about/ at 320 CSS px: button#go");
  });
  it("is not evaluated when no cell was walked at all", () => {
    expect(judgeFocus(report([unwalked()]))).toEqual({
      verdict: "not-evaluated",
      findings: [],
      reason: "no cell was walked with the keyboard",
    });
  });
});
