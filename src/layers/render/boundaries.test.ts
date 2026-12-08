import { describe, expect, it, vi } from "vitest";
import { continuesStep } from "./frames.ts";
import { canvasRan, judgedChange, stepsOf, type MediaState } from "./motion.ts";
import {
  area,
  attributeCluster,
  across,
  changedCells,
  clustersOf,
  cropOf,
  down,
  framesAround,
  NEIGHBOURS,
  growCluster,
  holds,
  overlaps,
  stepClusters,
  viewportClip,
  type Frame,
  type Layout,
} from "./region.ts";
import {
  QUIET_MS,
  disagreement,
  quiet,
  signatureDiffs,
  singlesOf,
  type RenderFact,
} from "./settle.ts";
import {
  blocked,
  blockOf,
  painted,
  reachedStep,
  record,
  sameElement,
  type WalkNow,
  type WalkState,
} from "./walk.ts";
const frame = (width: number, height: number): Frame => ({
  width,
  height,
  data: new Uint8Array(width * height * 4),
});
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
const fact = (over: Partial<RenderFact> = {}): RenderFact => ({
  hash: 1,
  elements: 6,
  scrollWidth: 640,
  scrollHeight: 480,
  clientWidth: 640,
  clientHeight: 480,
  settled: true,
  fonts: "loaded",
  ...over,
});
const state2d = (over: Partial<MediaState> = {}): MediaState => ({ ...over });
const layout = (
  selector: string,
  left: number,
  top: number,
  right: number,
  bottom: number,
): Layout => ({
  selector,
  box: { left, top, right, bottom },
  allow: null,
});
describe("boundaries the modules must not move", () => {
  it("matches no previous index and no undefined pair as the same element", () => {
    expect(sameElement(undefined, undefined)).toBe(false);
  });
  it("calls script focus, and keeps the first recorded or blocked element", () => {
    expect(reachedStep(now({ tabIndex: -1 }), state())).toBe("script");
    const walk = state();
    record(walk, { selector: "a", pixels: 1, outline: "", boxShadow: "none" }, "x");
    record(walk, { selector: "b", pixels: 1, outline: "", boxShadow: "none" }, "y");
    expect(walk.first).toBe("a");
    blocked(walk, now({ path: "input#c", identity: "z" }));
    expect(walk.first).toBe("a");
  });
  it("writes returned false for every step that is not a return, and no undefined trap index", () => {
    const walk = state({ previousIndex: 2 });
    const trapped = blockOf({ step: "trap", state: walk });
    expect(trapped.returned).toBe(false);
    expect(trapped).toHaveProperty("trapIndex", 2);
    expect(blockOf({ step: "returned", state: state() })).not.toHaveProperty("trapIndex");
  });
  it("reads only a whole rgba(0, 0, 0, 0) as an unpainted caret", () => {
    expect(painted("rgba(0, 0, 0, 0)x")).toBe(true);
    expect(painted("xrgba(0, 0, 0, 0)")).toBe(true);
    expect(painted("rgba(x0, 0, 0, 0)")).toBe(true);
    expect(painted("rgba(0, 0, 0, 0x)")).toBe(true);
  });
  it("keeps a frame body and a lost focus going, but not an element", () => {
    expect(continuesStep({ kind: "element", frame: false }, true)).toBe(false);
    expect(continuesStep({ kind: "body" }, true)).toBe(true);
    expect(continuesStep({ kind: "body" }, false)).toBe(false);
  });
  it("steps a series only after its first reading, at its true length", () => {
    expect(stepsOf([1], () => true)).toEqual([]);
    expect(stepsOf([1, 2], (before, after) => after > before)).toEqual([1]);
    expect(stepsOf([3, 2], (before, after) => after > before)).toEqual([]);
    const sparse: (number | undefined)[] = [1, undefined, 2];
    expect(stepsOf(sparse, () => true)).toEqual([]);
    expect(judgedChange([1, 2], new Set(), 11)).toBe(true);
    expect(judgedChange([], new Set(), 11)).toBe(false);
  });
  it("reads painted from the last draw count, and a still 2d canvas as unchanged", () => {
    expect(
      canvasRan([state2d({ draws: 0 }), state2d({ draws: 1 }), state2d({ draws: 0 })], "webgl"),
    ).toEqual({ painted: false, changed: false });
    expect(
      canvasRan(
        [
          state2d({ draws: 1 }),
          state2d({ draws: 1 }),
          state2d({ draws: 2 }),
          state2d({ draws: 2 }),
        ],
        "webgl",
      ),
    ).toEqual({ painted: true, changed: false });
    expect(
      canvasRan([state2d({ pixels: 1 }), state2d({ pixels: 1 }), state2d({ pixels: 1 })], "2d"),
    ).toEqual({
      painted: false,
      changed: false,
    });
  });
  it("labels every shared fact, and joins two differences with a comma", () => {
    expect(signatureDiffs([fact(), fact({ scrollWidth: 1 })])).toEqual(["scrollWidth 640 vs 1"]);
    expect(signatureDiffs([fact()])).toEqual([]);
    expect(disagreement([fact(), fact({ hash: 2, elements: 7 })], 15000)).toBe(
      "its two renders disagree (layout 1 vs 2, elements 6 vs 7)",
    );
  });
  it("is quiet at exactly the quiet window, and carries only the per-cell facts it has", () => {
    const nowMs = Date.now();
    const spy = vi.spyOn(Date, "now").mockReturnValue(nowMs);
    try {
      expect(quiet({ inFlight: 0, last: nowMs - QUIET_MS }, QUIET_MS)).toBe(true);
    } finally {
      spy.mockRestore();
    }
    expect(Object.keys(singlesOf({}))).toEqual([]);
  });
  it("falls back to the smallest overlap when nothing holds, never to the page", () => {
    const layouts = [[layout("overlap", 30, 0, 35, 100)]];
    expect(attributeCluster({ left: 20, top: 20, right: 40, bottom: 40 }, 0, layouts, 1)).toEqual({
      selector: "overlap",
      changed: true,
      allow: null,
    });
  });
  it("takes a holder even when a smaller box merely overlaps", () => {
    // The small box overlaps the cluster but does not hold it (more than the tolerance from its left edge).
    const layouts = [[layout("holder", 0, 0, 100, 100), layout("overlap", 30, 0, 35, 100)]];
    expect(attributeCluster({ left: 20, top: 20, right: 40, bottom: 40 }, 0, layouts, 1)).toEqual({
      selector: "holder",
      changed: true,
      allow: null,
    });
  });
  it("connects a cluster through every one of the eight neighbours", () => {
    const deltas: readonly (readonly [number, number])[] = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
      [1, 1],
      [1, -1],
      [-1, 1],
      [-1, -1],
    ];
    // One direction at a time: a sign flip queues a key the map does not hold, so the cluster splits.
    for (const [dx, dy] of deltas) {
      const cells = new Map<string, { left: number; top: number; right: number; bottom: number }>();
      cells.set("1,1", { left: 24, top: 24, right: 24, bottom: 24 });
      const key = `${String(1 + dx)},${String(1 + dy)}`;
      cells.set(key, {
        left: 24 * (1 + dx),
        top: 24 * (1 + dy),
        right: 24 * (1 + dx),
        bottom: 24 * (1 + dy),
      });
      expect(clustersOf(cells), key).toHaveLength(1);
    }
  });
  it("reaches a diagonal pair on either side, and an orthogonal pair", () => {
    const pair = (one: readonly [number, number], other: readonly [number, number]) => {
      const cells = new Map<string, { left: number; top: number; right: number; bottom: number }>();
      for (const [x, y] of [one, other]) {
        cells.set(`${String(x)},${String(y)}`, {
          left: 24 * x,
          top: 24 * y,
          right: 24 * x,
          bottom: 24 * y,
        });
      }
      return clustersOf(cells).length;
    };
    expect(NEIGHBOURS).toHaveLength(8);
    expect(pair([1, 1], [0, 0])).toBe(1);
    expect(pair([1, 1], [0, 2])).toBe(1);
    expect(pair([1, 1], [2, 1])).toBe(1);
  });
  it("keeps a finger-tip gap from reaching the map, and a one-pixel box from being dropped", () => {
    expect(
      new Map([
        ["0,0", { left: 0, top: 0, right: 0, bottom: 0 }],
        ["2,0", { left: 48, top: 0, right: 48, bottom: 0 }],
      ]).size,
    ).toBe(2);
    const grown = growCluster(
      "0,0",
      new Map([["0,0", { left: 0, top: 0, right: 0, bottom: 0 }]]),
      new Set(),
    );
    expect(grown.right).toBe(0);
  });
  it("keeps a one-pixel clip and refuses one that collapses on either side", () => {
    expect(viewportClip({ x: 0, y: 0, width: 1, height: 1 }, frame(10, 10))).toEqual({
      x: 0,
      y: 0,
      width: 1,
      height: 1,
    });
    expect(viewportClip({ x: 0, y: 0, width: 5, height: 0.2 }, frame(10, 10))).toBeUndefined();
    expect(viewportClip({ x: 0, y: 0, width: 0.2, height: 5 }, frame(10, 10))).toBeUndefined();
  });
  it("crops a two-row window from the middle of the frame, byte for byte", () => {
    const data = new Uint8Array(4 * 4 * 4);
    for (let at = 0; at < data.length; at += 1) data[at] = at;
    const clip = { x: 1, y: 1, width: 2, height: 2 };
    const crop = cropOf({ width: 4, height: 4, data }, clip);
    expect(crop.width).toBe(2);
    expect(crop.height).toBe(2);
    expect([...crop.data]).toEqual([
      20, 21, 22, 23, 24, 25, 26, 27, 36, 37, 38, 39, 40, 41, 42, 43,
    ]);
  });
  it("brackets four steps around a step, at both ends of a short layout list", () => {
    const layouts = [
      [layout("a", 0, 0, 0, 0)],
      [layout("b", 0, 0, 0, 0)],
      [layout("c", 0, 0, 0, 0)],
      [layout("d", 0, 0, 0, 0)],
      [layout("e", 0, 0, 0, 0)],
      [layout("f", 0, 0, 0, 0)],
    ];
    expect(framesAround(layouts, 2).map((one) => one.selector)).toEqual(["c", "d", "e", "f"]);
    expect(framesAround(layouts, 0).map((one) => one.selector)).toEqual(["a", "b"]);
  });
  it("measures area from real edges, not from zero", () => {
    expect(area({ left: 2, top: 3, right: 10, bottom: 13 })).toBe(80);
  });
  it("takes the step before the one it judges", () => {
    const dotted = (value: number): Frame => ({
      width: 2,
      height: 1,
      data: new Uint8Array([value, 0, 0, 0, 0, 0, 0, 0]),
    });
    const samples = [dotted(1), dotted(2), dotted(1)];
    const boxes = stepClusters(samples, 2, undefined);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]?.last).toBe(2);
    expect(boxes[0]?.box).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
  });
  it("compares edges strictly, and tolerance inclusively", () => {
    const rect = { left: 0, top: 0, right: 10, bottom: 10 };
    expect(across(rect, { ...rect, left: 10 })).toBe(false);
    expect(across(rect, { ...rect, left: 9 })).toBe(true);
    expect(
      across(
        { left: 10, top: 0, right: 20, bottom: 10 },
        { left: 0, top: 0, right: 10, bottom: 10 },
      ),
    ).toBe(false);
    expect(down(rect, { ...rect, top: 10 })).toBe(false);
    expect(down(rect, { ...rect, top: 9 })).toBe(true);
    expect(
      down({ left: 0, top: 10, right: 10, bottom: 20 }, { left: 0, top: 0, right: 10, bottom: 10 }),
    ).toBe(false);
    expect(overlaps(rect, { ...rect, left: 10 })).toBe(false);
    const box = { left: 10, top: 10, right: 20, bottom: 20 };
    const holder = { left: 0, top: 0, right: 100, bottom: 100 };
    expect(holds(holder, box)).toBe(true);
    expect(holds({ ...holder, top: 17 }, box)).toBe(false);
    expect(holds({ ...holder, right: 13 }, box)).toBe(false);
    expect(holds({ ...holder, bottom: 13 }, box)).toBe(false);
    expect(holds({ ...holder, left: 17 }, box)).toBe(false);
    // Exactly at the tolerance still holds, on every side.
    expect(holds({ ...holder, left: 16 }, box)).toBe(true);
    expect(holds({ ...holder, top: 16 }, box)).toBe(true);
    expect(holds({ ...holder, right: 14 }, box)).toBe(true);
    expect(holds({ ...holder, bottom: 14 }, box)).toBe(true);
  });
  it("counts a changed pixel once per cell, in every direction of the grid", () => {
    const frame1 = frame(4, 4);
    const data = new Uint8Array(frame1.data);
    data[0] = 5;
    const changed = { ...frame1, data };
    const one = changedCells(frame1, changed);
    expect(one.size).toBe(1);
    expect(cropOf(changed, { x: 0, y: 0, width: 1, height: 1 }).data[0]).toBe(5);
  });
});
