import { describe, expect, it } from "vitest";
import {
  FIRST_PAINT_STEPS,
  TRAILING_STEPS,
  canvasRan,
  cappedFact,
  colorScheme,
  changedSteps,
  drawnAndColoured,
  judgedChange,
  launchArgsOf,
  MOTION_MAX_MEDIA,
  MOTION_SAMPLES,
  MOTION_WINDOW_MS,
  movesAgain,
  offscreenByKind,
  ownRises,
  owned,
  settlesEarly,
  stepsOf,
  videoRan,
  type MediaState,
} from "./motion.ts";
import type { Frame } from "./region.ts";
const frame = (colours: readonly number[]): Frame => {
  const data = new Uint8Array(colours.length * 4);
  colours.forEach((colour, at) => {
    data[at * 4] = colour;
    data[at * 4 + 1] = colour;
    data[at * 4 + 2] = colour;
    data[at * 4 + 3] = 255;
  });
  return { width: colours.length, height: 1, data };
};
const state = (over: Partial<MediaState> = {}): MediaState => ({ ...over });
describe("the media step machine", () => {
  it("lists the steps after the first at which a series differs", () => {
    expect(stepsOf([1, 1, 2, 2, 3], (before, after) => before !== after)).toEqual([2, 4]);
    expect(stepsOf([], () => true)).toEqual([]);
    expect(stepsOf([1], () => true)).toEqual([]);
    expect(stepsOf([1, 2], () => false)).toEqual([]);
  });
  it("finds the readings where an element's own activity rose", () => {
    const opening = [state({ own: 0 }), state({ own: 4 })];
    const states = [
      [state({ own: 0 }), state({ own: 4 })],
      [state({ own: 1 }), state({ own: 4 })],
      [state({ own: 2 }), state({ own: 5 })],
    ];
    expect([...ownRises(opening, states, 0)]).toEqual([1, 2]);
    expect([...ownRises(opening, states, 1)]).toEqual([2]);
    expect([...ownRises(opening, states, 5)]).toEqual([]);
  });
  it("counts a change as owned only with a rise in its step or the one before", () => {
    expect(owned([], new Set([0, 1]))).toBe(false);
    expect(owned([2], new Set([1]))).toBe(true);
    expect(owned([2], new Set([2]))).toBe(true);
    expect(owned([2, 3], new Set([1, 2]))).toBe(true);
    expect(owned([2, 3], new Set([1]))).toBe(false);
  });
  it("moves when there is more than one change, or one after the first two steps", () => {
    expect(movesAgain([1])).toBe(false);
    expect(movesAgain([FIRST_PAINT_STEPS])).toBe(false);
    expect(movesAgain([FIRST_PAINT_STEPS + 1])).toBe(true);
    expect(movesAgain([1, 2])).toBe(true);
    expect(movesAgain([])).toBe(false);
  });
  it("settles a region only on one change at the first step, quiet for the trailing four", () => {
    expect(settlesEarly([1], false, 11)).toBe(true);
    expect(settlesEarly([0], false, 11)).toBe(true);
    expect(settlesEarly([2], false, 11)).toBe(false);
    expect(settlesEarly([1, 2], false, 11)).toBe(false);
    expect(settlesEarly([1], true, 11)).toBe(false);
    expect(settlesEarly([1], false, 1 + TRAILING_STEPS)).toBe(false);
    expect(settlesEarly([1], false, 2 + TRAILING_STEPS)).toBe(true);
  });
  it("judges an unowned change as a region, and an owned one by its own steps", () => {
    expect(judgedChange([1], new Set([0]), 11)).toBe(false);
    expect(judgedChange([1], new Set(), 11)).toBe(false);
    expect(judgedChange([1], new Set(), 1 + TRAILING_STEPS)).toBe(true);
    expect(judgedChange([3], new Set([2]), 11)).toBe(true);
  });
  it("names the distinct changed steps in order", () => {
    expect(changedSteps([{ last: 3 }, { last: 1 }, { last: 3 }])).toEqual([1, 3]);
    expect(changedSteps([])).toEqual([]);
  });
});
describe("media facts", () => {
  it("says a video ran when it played or its clock stepped", () => {
    expect(videoRan([state(), state()])).toBe(false);
    expect(videoRan([state({ moved: true })])).toBe(true);
    expect(videoRan([state({ clock: 0 }), state({ clock: 1 })])).toBe(true);
    expect(videoRan([state({ clock: 1 }), state({ clock: 1 })])).toBe(false);
    expect(videoRan([])).toBe(false);
  });
  it("reads a 2d canvas by its pixels and any other by its draws", () => {
    expect(
      canvasRan(
        [state({ pixels: 1, painted: true }), state({ pixels: 2 }), state({ pixels: 3 })],
        "2d",
      ),
    ).toEqual({ painted: true, changed: true });
    expect(canvasRan([state({ pixels: 1 }), state({ pixels: 1 })], "2d")).toEqual({
      painted: false,
      changed: false,
    });
    expect(
      canvasRan([state({ draws: 0 }), state({ draws: 2 }), state({ draws: 3 })], "webgl"),
    ).toEqual({ painted: true, changed: true });
    expect(canvasRan([state({ draws: 0 }), state({ draws: 0 })], "webgl")).toEqual({
      painted: false,
      changed: false,
    });
    expect(canvasRan([state(), state()], null).painted).toBe(false);
  });
  it("calls a frame painted with more than one colour, and a webgl canvas only after a draw", () => {
    expect(drawnAndColoured([frame([1, 1])], null)).toBe(false);
    expect(drawnAndColoured([frame([1, 2])], null)).toBe(true);
    expect(drawnAndColoured([frame([1, 2])], 0)).toBe(false);
    expect(drawnAndColoured([frame([1, 2])], 1)).toBe(true);
    expect(drawnAndColoured([], 2)).toBe(false);
  });
  it("reads an off-screen element by its own kind, never as a pass by default", () => {
    const element = { selector: "canvas#c", kind: "canvas", allow: null };
    expect(offscreenByKind(element, "webgl", null, [])).toEqual({
      selector: "canvas#c",
      kind: "canvas",
      backend: "webgl",
      adapter: null,
      allow: null,
      offscreen: true,
      painted: false,
      changed: false,
    });
    expect(
      offscreenByKind({ ...element, kind: "video" }, "webgl", null, [
        state({ kind: "video", moved: true }),
      ]),
    ).toMatchObject({ painted: true, changed: true });
    expect(
      offscreenByKind(element, "2d", null, [
        state({ pixels: 1, painted: true }),
        state({ pixels: 2 }),
        state({ pixels: 3 }),
      ]),
    ).toMatchObject({ painted: true, changed: true });
  });
  it("names a canvas past the cap, painted false and changed false", () => {
    expect(cappedFact({ selector: "canvas#late", kind: "canvas", backend: "webgl" })).toEqual({
      selector: "canvas#late",
      kind: "canvas",
      backend: "webgl",
      adapter: null,
      allow: undefined,
      painted: false,
      changed: false,
      capped: true,
    });
  });
});

describe("the motion window constants", () => {
  it("holds the window, its samples and the media cap", () => {
    expect(MOTION_WINDOW_MS).toBe(2000);
    expect(MOTION_SAMPLES).toBe(11);
    expect(MOTION_MAX_MEDIA).toBe(8);
  });
});

describe("the theme emulation", () => {
  it("asks for the colour scheme only when the theme uses a media query", () => {
    expect(colorScheme(null)).toEqual({});
    expect(colorScheme({ mechanism: "media", scheme: "dark" })).toEqual({ colorScheme: "dark" });
    expect(colorScheme({ mechanism: "class", scheme: "dark" })).toEqual({});
  });
});

describe("the optional launch args", () => {
  it("is empty with no value or a blank one, and splits a value on whitespace", () => {
    expect(launchArgsOf(undefined)).toEqual({});
    expect(launchArgsOf("  ")).toEqual({});
    expect(launchArgsOf(" --a  --b ")).toEqual({ args: ["--a", "--b"] });
  });
});
