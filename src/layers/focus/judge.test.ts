import { describe, expect, it } from "vitest";
import { FOCUS_DIFF_MIN, judgeFocus } from "./judge.ts";
import type { FocusReading } from "./judge.ts";
import type { FocusCell, FocusElement, FocusFacts, FocusReport } from "./types.ts";
const element = (selector: string, over: Partial<FocusElement> = {}): FocusElement => ({
  selector,
  pixels: 120,
  outline: "auto 1px",
  boxShadow: "none",
  index: 0,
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
const reasonOf = (reading: FocusReading): string =>
  reading.verdict === "not-evaluated" ? reading.reason : "";
const noteOf = (reading: FocusReading): string => (reading.verdict === "pass" ? reading.note : "");
describe("G3 W-45 focus", () => {
  it("passes a page whose every keyboard-reachable element changes visibly, and says how little it measured", () => {
    const judged = judgeFocus(report([cell()]));
    expect(judged.verdict).toBe("pass");
    expect(noteOf(judged)).toBe("2 keyboard-reachable element(s), the least indicator 120 px");
  });
  it("says the least of the indicators, not the most, when they differ", () => {
    const judged = judgeFocus(
      report([
        cell({
          focus: facts({ elements: [element("a", { pixels: 400 }), element("b", { pixels: 40 })] }),
        }),
      ]),
    );
    expect(noteOf(judged)).toBe("2 keyboard-reachable element(s), the least indicator 40 px");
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
    const one = (pixels: number): FocusCell =>
      cell({ focus: facts({ elements: [element("button#go", { pixels })] }) });
    expect(judgeFocus(report([one(FOCUS_DIFF_MIN - 1)])).verdict).toBe("refuse");
    expect(judgeFocus(report([one(FOCUS_DIFF_MIN)])).verdict).toBe("pass");
  });
  it("does not evaluate a trap, a page the keyboard reached nothing on, or a walk that did not return", () => {
    // A trap the walk could not name: the reason says one element, not nothing.
    const unnamed = facts({ returned: false, trap: true });
    const untrapped = judgeFocus(
      report([cell({ focus: { ...unnamed, elements: unnamed.elements } })]),
    );
    expect(reasonOf(untrapped)).toBe(
      "/ at 1280 CSS px: focus stayed on one element across two tabs, so the tab order was not walked",
    );
    const trapped = judgeFocus(
      report([cell({ focus: facts({ returned: false, trap: true, trapAt: "button#go" }) })]),
    );
    expect(reasonOf(trapped)).toBe(
      "/ at 1280 CSS px: focus stayed on button#go across two tabs, so the tab order was not walked",
    );
    const empty = judgeFocus(
      report([cell({ focus: facts({ returned: false, first: null, elements: [], tabs: 0 }) })]),
    );
    expect(reasonOf(empty)).toBe("/ at 1280 CSS px: the keyboard reached no element");
    const wandered = judgeFocus(
      report([cell({ focus: facts({ returned: false, first: "a#home", tabs: 3 }) })]),
    );
    expect(reasonOf(wandered)).toBe(
      "/ at 1280 CSS px: the walk did not return to a#home in 3 tabs",
    );
  });
  it("joins the reasons of every cell it could not judge, one after the other", () => {
    const judged = judgeFocus(
      report([
        cell({
          route: "/",
          width: 320,
          focus: facts({ returned: false, first: null, elements: [] }),
        }),
        cell({
          route: "/about/",
          width: 320,
          focus: facts({ returned: false, trap: true, trapAt: "a" }),
        }),
      ]),
    );
    expect(reasonOf(judged)).toBe(
      "/ at 320 CSS px: the keyboard reached no element; /about/ at 320 CSS px: focus stayed on a across two tabs, so the tab order was not walked",
    );
  });
  it("does not count a trap's held element as a break, and still refuses a break it did measure", () => {
    const held = {
      selector: "button#held",
      pixels: 0,
      outline: "none 0px",
      boxShadow: "none",
      index: 1,
    };
    const other = {
      selector: "a#one",
      pixels: 0,
      outline: "none 0px",
      boxShadow: "none",
      index: 0,
    };
    const ringed = {
      selector: "a#two",
      pixels: 40,
      outline: "solid 3px",
      boxShadow: "none",
      index: 4,
    };
    const trapped = {
      returned: false,
      trap: true,
      tabs: 2,
      first: "a#one",
      trapAt: "button#held",
      trapIndex: 1,
      elements: [other, held],
    };
    const refused = judgeFocus({
      version: 1,
      cells: [{ route: "/", width: 1280, status: 200, agreed: true, focus: trapped }],
    });
    expect(refused.verdict).toBe("refuse");
    expect(refused.findings).toHaveLength(1);
    expect(refused.findings[0]?.message).toContain("a#one");
    const clean = judgeFocus({
      version: 1,
      cells: [
        {
          route: "/",
          width: 1280,
          status: 200,
          agreed: true,
          focus: { ...trapped, elements: [ringed, held] },
        },
      ],
    });
    expect(clean.verdict).toBe("not-evaluated");
    expect(clean.verdict === "not-evaluated" ? clean.reason : "").toContain("button#held");
  });
  it("asks for no block from a cell it never walked: a themed cell and a walked plain cell both leave the pass alone", () => {
    const good = {
      returned: true,
      trap: false,
      tabs: 1,
      first: "a#one",
      elements: [element("a#one", { index: 0, pixels: 40 })],
    };
    const judged = judgeFocus({
      version: 1,
      cells: [
        {
          route: "/plain",
          width: 1280,
          status: 200,
          agreed: true,
          reducedMotion: false,
          theme: null,
          focus: good,
        },
        {
          route: "/themed",
          width: 1280,
          status: 200,
          agreed: true,
          reducedMotion: false,
          theme: "rose-pine",
        },
        {
          route: "/reduced",
          width: 1280,
          status: 200,
          agreed: true,
          reducedMotion: true,
          theme: null,
        },
      ],
    });
    expect(judged.verdict).toBe("pass");
  });
  it("is not-evaluated for a plain cell the rig could not agree on and the walk gave no block, so a broken render never passes", () => {
    const judged = judgeFocus({
      version: 1,
      cells: [
        {
          route: "/unagreed",
          width: 1280,
          status: 0,
          agreed: false,
          reducedMotion: false,
          theme: null,
        },
      ],
    });
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain(
      "/unagreed at 1280 CSS px: the walk produced no block",
    );
  });
  it("is not-evaluated, naming the element, when its own inline style pins the caret with !important", () => {
    const pinned = {
      returned: true,
      trap: false,
      tabs: 2,
      first: "input#pin",
      caretBlocked: ["input#pin"],
      elements: [],
    };
    const judged = judgeFocus({
      version: 1,
      cells: [
        {
          route: "/form",
          width: 1280,
          status: 200,
          agreed: true,
          reducedMotion: false,
          theme: null,
          focus: pinned,
        },
      ],
    });
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain(
      "the caret could not be hidden on input#pin",
    );
  });
  it("is not-evaluated when focus sat inside a closed root, naming the host", () => {
    const hidden = {
      returned: false,
      trap: false,
      tabs: 1,
      first: null,
      closedShadow: "div#host",
      elements: [],
    };
    const judged = judgeFocus({
      version: 1,
      cells: [
        {
          route: "/panel",
          width: 1280,
          status: 200,
          agreed: true,
          reducedMotion: false,
          theme: null,
          focus: hidden,
        },
      ],
    });
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain(
      "focus is inside a closed shadow root of div#host",
    );
  });
  it("is not-evaluated when a walk failed, with the walk's own message", () => {
    const failed = {
      returned: false,
      trap: false,
      tabs: 0,
      first: null,
      elements: [],
      walkFailed: "CSS.escape is not a function",
    };
    const judged = judgeFocus({
      version: 1,
      cells: [
        {
          route: "/quoted",
          width: 1280,
          status: 200,
          agreed: true,
          reducedMotion: false,
          theme: null,
          focus: failed,
        },
      ],
    });
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain(
      "focus walk failed: CSS.escape is not a function",
    );
  });
  it("is not-evaluated for a plain cell with no focus block, naming its route, so a missing walk never passes", () => {
    const good = {
      returned: true,
      trap: false,
      tabs: 1,
      first: "a#one",
      elements: [element("a#one", { index: 0, pixels: 40 })],
    };
    const judged = judgeFocus({
      version: 1,
      cells: [
        {
          route: "/good",
          width: 1280,
          status: 200,
          agreed: true,
          reducedMotion: false,
          theme: null,
          focus: good,
        },
        {
          route: "/missing",
          width: 1280,
          status: 200,
          agreed: true,
          reducedMotion: false,
          theme: null,
        },
      ],
    });
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain(
      "/missing at 1280 CSS px: the walk produced no block",
    );
  });
  it("is not-evaluated when focus left the tab order, naming what it left after", () => {
    const orphaned = {
      returned: false,
      trap: false,
      tabs: 1,
      first: "button#o1",
      orphanedAfter: "button#o1",
      elements: [element("button#o1", { index: 0, pixels: 40 })],
    };
    const judged = judgeFocus({
      version: 1,
      cells: [{ route: "/", width: 1280, status: 200, agreed: true, focus: orphaned }],
    });
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain(
      "focus left the tab order after button#o1",
    );
  });
  it("is not-evaluated when the refocus did not return, naming the element it was measuring", () => {
    const lost = {
      returned: false,
      trap: false,
      tabs: 1,
      first: "div#host",
      refocusLost: "div#host",
      elements: [],
    };
    const judged = judgeFocus({
      version: 1,
      cells: [{ route: "/", width: 1280, status: 200, agreed: true, focus: lost }],
    });
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain(
      "refocus did not return to div#host",
    );
  });
  it("refuses when a break was measured and the walk then met a frame: a break outranks an ending", () => {
    const framed = {
      returned: false,
      trap: false,
      tabs: 2,
      first: "a#one",
      frame: "iframe#f",
      elements: [
        { selector: "a#one", pixels: 0, outline: "none 0px", boxShadow: "none", index: 3 },
      ],
    };
    const judged = judgeFocus({
      version: 1,
      cells: [{ route: "/", width: 1280, status: 200, agreed: true, focus: framed }],
    });
    expect(judged.verdict).toBe("refuse");
    expect(judged.findings[0]?.message).toContain("a#one shows no visible focus indicator");
  });
  it("is not-evaluated at a frame even when the walk says it returned, and names it", () => {
    const framed = {
      returned: true,
      trap: false,
      tabs: 2,
      first: "a#one",
      frame: "iframe#f",
      elements: [],
    };
    const judged = judgeFocus({
      version: 1,
      cells: [{ route: "/", width: 1280, status: 200, agreed: true, focus: framed }],
    });
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain(
      "focus entered iframe#f; content inside frames is not walked",
    );
  });
  it("judges every walked cell and skips one the walk did not cover (a reduce or themed render)", () => {
    const judged = judgeFocus(
      report([
        cell({ route: "/", width: 320 }),
        cell({ route: "/about/", width: 320 }),
        unwalked(),
      ]),
    );
    expect(judged.verdict).toBe("pass");
    expect(noteOf(judged)).toBe("4 keyboard-reachable element(s), the least indicator 120 px");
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
    const judged = judgeFocus(report([unwalked()]));
    expect(judged).toEqual({
      verdict: "not-evaluated",
      findings: [],
      reason: "no cell was walked with the keyboard",
    });
  });
});
