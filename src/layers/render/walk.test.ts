import { describe, expect, it } from "vitest";
import {
  FOCUS_MAX_TABS,
  FOCUS_PAD,
  blockOf,
  blocked,
  clipOf,
  endedAt,
  failedWalk,
  midWalk,
  namedBy,
  orphaned,
  painted,
  reachedStep,
  record,
  sameElement,
  scriptFocus,
  trappedAt,
  walksFocus,
  whereOf,
  type WalkNow,
  type WalkState,
} from "./walk.ts";
const now = (over: Partial<WalkNow> = {}): WalkNow => ({
  kind: "element",
  tabIndex: 0,
  contentEditable: false,
  scroller: false,
  prefix: "",
  path: "button#b",
  identity: "1",
  index: 1,
  frame: false,
  ...over,
});
const state = (over: Partial<WalkState> = {}): WalkState => ({
  first: null,
  previous: null,
  tabs: 0,
  next: 0,
  elements: [],
  caretBlocked: [],
  ...over,
});
const element = (selector: string) => ({
  selector,
  pixels: 9,
  outline: "solid 3px",
  boxShadow: "none",
});
describe("the walk's clip and colours", () => {
  it("pads the box by four pixels and clamps it to the viewport, never below one pixel", () => {
    expect(clipOf({ x: 20, y: 20, width: 40, height: 20 }, { width: 640, height: 480 })).toEqual({
      x: 16,
      y: 16,
      width: 48,
      height: 28,
    });
    // Off the left and top: the pad cannot make a negative origin.
    expect(clipOf({ x: 1, y: 2, width: 1, height: 1 }, { width: 100, height: 100 })).toEqual({
      x: 0,
      y: 0,
      width: 6,
      height: 7,
    });
    // Off the right and bottom: the clip stops at the viewport, and is still at least one pixel.
    expect(clipOf({ x: 99, y: 99, width: 10, height: 10 }, { width: 100, height: 100 })).toEqual({
      x: 95,
      y: 95,
      width: 5,
      height: 5,
    });
    expect(clipOf({ x: 99, y: 99, width: 0, height: 0 }, { width: 100, height: 100 })).toEqual({
      x: 95,
      y: 95,
      width: 5,
      height: 5,
    });
    // A box entirely outside the viewport still yields one pixel, never a zero-sized crop.
    expect(clipOf({ x: 200, y: 200, width: 10, height: 10 }, { width: 100, height: 100 })).toEqual({
      x: 196,
      y: 196,
      width: 1,
      height: 1,
    });
  });
  it("counts a transparent caret as unpainted, and any other colour as painted", () => {
    expect(painted("transparent")).toBe(false);
    expect(painted("rgba(0, 0, 0, 0)")).toBe(false);
    expect(painted("rgba(0,0,0,0)")).toBe(false);
    expect(painted("rgba(204, 0, 0, 0)")).toBe(true);
    expect(painted("rgb(0, 0, 0)")).toBe(true);
    expect(painted("red")).toBe(true);
  });
});
describe("the walk's step machine", () => {
  it("ends on a frame before anything else is asked", () => {
    expect(reachedStep(now({ frame: true }), state())).toBe("frame");
  });
  it("calls a negative tabindex that cannot hold the tab order script focus, but not an editable or a scroller", () => {
    expect(scriptFocus(now({ tabIndex: -1 }))).toBe(true);
    expect(scriptFocus(now({ tabIndex: -1, contentEditable: true }))).toBe(false);
    expect(scriptFocus(now({ tabIndex: -1, scroller: true }))).toBe(false);
    expect(scriptFocus(now({ tabIndex: -2, contentEditable: true }))).toBe(false);
    expect(scriptFocus(now({ tabIndex: 0 }))).toBe(false);
    expect(scriptFocus(now({ tabIndex: 3 }))).toBe(false);
  });
  it("returns to the first element, traps on the previous one, and otherwise continues", () => {
    const walk = state({ firstKey: "a", previousKey: "b" });
    expect(reachedStep(now({ identity: "a" }), walk)).toBe("returned");
    expect(reachedStep(now({ identity: "b" }), walk)).toBe("trap");
    expect(reachedStep(now({ identity: "c" }), walk)).toBe("continue");
    expect(reachedStep(now({ identity: "a" }), state())).toBe("continue");
  });
  it("matches only a defined previous index", () => {
    expect(sameElement("a", "a")).toBe(true);
    expect(sameElement("a", "b")).toBe(false);
    expect(sameElement("a", undefined)).toBe(false);
  });
});
describe("the walk's recorded state", () => {
  it("records the first element as the start, and moves the previous element on", () => {
    const walk = state();
    record(walk, element("a"), "x");
    expect(walk).toMatchObject({
      first: "a",
      firstKey: "x",
      previous: "a",
      previousKey: "x",
      previousIndex: 1,
      tabs: 1,
      next: 1,
    });
    expect(walk.elements).toEqual([{ ...element("a"), index: 1 }]);
    record(walk, element("b"), "y");
    expect(walk).toMatchObject({
      previous: "b",
      previousKey: "y",
      previousIndex: 2,
      tabs: 2,
      next: 2,
    });
  });
  it("blocks a caret that could not be hidden, once it is the first step", () => {
    const walk = state();
    blocked(walk, now({ path: "input#f", identity: "f", index: 7 }));
    expect(walk).toMatchObject({
      firstKey: "f",
      previous: "input#f",
      previousKey: "f",
      previousIndex: undefined,
      tabs: 1,
      caretBlocked: ["input#f"],
    });
    expect(walk.first).toBe("input#f");
  });
  it("ends the order on the body only after an element, and nowhere when no element was walked", () => {
    expect(orphaned(state({ previous: "button#b" }))).toEqual({
      state: state({ previous: "button#b" }),
      step: "orphaned",
      where: "button#b",
    });
    expect(orphaned(state())).toBeUndefined();
  });
  it("carries the element a step ended on, and omits the field when it ended nowhere", () => {
    expect(endedAt(state(), "returned", "button#b")).toMatchObject({
      step: "returned",
      where: "button#b",
    });
    expect(endedAt(state(), "capped", null)).not.toHaveProperty("where");
    expect(endedAt(state(), "capped")).not.toHaveProperty("where");
    expect(whereOf(now({ path: "a#b" }))).toBe("a#b");
    expect(whereOf(null)).toBeNull();
  });
});
describe("the walk's block", () => {
  it("names what a step met, by the step's own field", () => {
    expect(namedBy({ step: "trap", where: "a" })).toEqual({ trapAt: "a" });
    expect(namedBy({ step: "refocus", where: "b" })).toEqual({ refocusLost: "b" });
    expect(namedBy({ step: "frame", where: "c" })).toEqual({ frame: "c" });
    expect(namedBy({ step: "closed", where: "d" })).toEqual({ closedShadow: "d" });
    expect(namedBy({ step: "script" })).toEqual({});
    expect(namedBy({ step: "script", where: "e" })).toEqual({ orphanedAfter: "e" });
    expect(namedBy({ step: "orphaned", where: "f" })).toEqual({ orphanedAfter: "f" });
    expect(namedBy({ step: "returned" })).toEqual({});
    expect(namedBy({ step: "returned", where: "g" })).toEqual({});
  });
  it("gives a trap's held index, and nothing for any other ending", () => {
    expect(trappedAt({ step: "trap", state: state({ previousIndex: 9 }) })).toBe(9);
    expect(trappedAt({ step: "returned", state: state({ previousIndex: 9 }) })).toBeUndefined();
    expect(trappedAt({ step: "trap", state: state() })).toBeUndefined();
  });
  it("writes the block a completed walk carries, omitting the optional names", () => {
    const walk = state({ first: "a", previous: "b", previousIndex: 2, tabs: 2, elements: [] });
    const block = blockOf({ step: "returned", state: walk });
    expect(block).toEqual({ returned: true, trap: false, tabs: 2, first: "a", elements: [] });
    const trapped = blockOf({
      step: "trap",
      state: { ...walk, previousIndex: 2, caretBlocked: ["input#f"] },
    });
    expect(trapped).toMatchObject({ trap: true, trapIndex: 2, caretBlocked: ["input#f"] });
    expect(blockOf({ step: "frame", state: walk, where: "iframe#f" })).toMatchObject({
      frame: "iframe#f",
    });
  });
  it("writes a failed walk with the error's message, cut to 300 characters, and never a pass", () => {
    const long = "x".repeat(400);
    expect(failedWalk(new Error(long))).toEqual({
      returned: false,
      trap: false,
      tabs: 0,
      first: null,
      elements: [],
      walkFailed: "x".repeat(300),
    });
    expect(failedWalk("plain")).toMatchObject({ walkFailed: "plain" });
  });
  it("keeps the error when the page stayed, and names a navigation whatever the browser said", () => {
    const error = new Error("boom");
    expect(midWalk(error, true)).toBe(error);
    expect(midWalk("boom", true)).toEqual(new Error("boom"));
    expect(midWalk(error, false)).toEqual(new Error("the page navigated during the walk"));
  });
  it("walks the plain cell only: no reduce, no theme", () => {
    expect(walksFocus({ reducedMotion: false })).toBe(true);
    expect(walksFocus({ reducedMotion: false, theme: null })).toBe(true);
    expect(walksFocus({ reducedMotion: true, theme: null })).toBe(false);
    expect(walksFocus({ theme: null })).toBe(false);
    expect(walksFocus({ reducedMotion: false, theme: { mechanism: "media" } })).toBe(false);
  });
  it("keeps the walk's constants", () => {
    expect(FOCUS_PAD).toBe(4);
    expect(FOCUS_MAX_TABS).toBe(200);
  });
});
