import { describe, expect, it } from "vitest";
import {
  CLUSTER_CELL,
  CLUSTER_TOLERANCE,
  across,
  area,
  attributeCluster,
  changedBoxes,
  changedCells,
  changedPixels,
  clustersOf,
  colourAt,
  coverageOf,
  cropOf,
  down,
  differsAt,
  fold,
  framesAround,
  growCluster,
  holds,
  markCell,
  mergeOne,
  overlaps,
  overlapped,
  paintedFrame,
  sameSize,
  scaleBox,
  scaleOf,
  stepBoxes,
  stepClusters,
  viewportOf,
  stretch,
  union,
  viewportClip,
  type Frame,
  type Layout,
} from "./region.ts";
const frame = (width: number, height: number, data?: Uint8Array): Frame => ({
  width,
  height,
  data: data ?? new Uint8Array(width * height * 4),
});
const paint = (one: Frame, x: number, y: number, value: number): Frame => {
  const data = new Uint8Array(one.data);
  const at = (y * one.width + x) * 4;
  data[at] = value;
  data[at + 1] = value;
  data[at + 2] = value;
  data[at + 3] = 255;
  return { ...one, data };
};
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
describe("frames and pixels", () => {
  it("compares size and the RGB bytes, not alpha", () => {
    expect(sameSize(frame(2, 2), frame(2, 2))).toBe(true);
    expect(sameSize(frame(2, 2), frame(2, 3))).toBe(false);
    const a = new Uint8Array([1, 2, 3, 0]);
    const b = new Uint8Array([1, 2, 3, 255]);
    expect(differsAt(a, b, 0)).toBe(false);
    expect(differsAt(new Uint8Array([0, 2, 3]), new Uint8Array([1, 2, 3]), 0)).toBe(true);
    expect(differsAt(new Uint8Array([1, 0, 3]), new Uint8Array([1, 1, 3]), 0)).toBe(true);
    expect(differsAt(new Uint8Array([1, 2, 0]), new Uint8Array([1, 2, 1]), 0)).toBe(true);
  });
  it("counts changed pixels, and treats a size change as fully changed", () => {
    const still = frame(2, 1);
    expect(changedPixels(still, still)).toBe(0);
    expect(changedPixels(still, frame(3, 1))).toBe(Number.MAX_SAFE_INTEGER);
    const one = paint(still, 0, 0, 7);
    expect(changedPixels(still, one)).toBe(1);
    expect(changedPixels(one, paint(one, 1, 0, 9))).toBe(1);
  });
  it("reads an RGBA word, and tells a clear frame from a painted one", () => {
    expect(colourAt(new Uint8Array([1, 2, 3, 4]), 0)).toBe(0x01020304);
    expect(colourAt(new Uint8Array([]), 0)).toBe(0);
    expect(paintedFrame(frame(2, 1))).toBe(false);
    expect(paintedFrame(paint(paint(frame(2, 1), 0, 0, 1), 1, 0, 2))).toBe(true);
  });
});
describe("clips and crops", () => {
  it("clips a box to the viewport, rounding in and out, and refuses an empty one", () => {
    expect(viewportClip({ x: 1.5, y: 2.5, width: 3, height: 4 }, frame(10, 10))).toEqual({
      x: 2,
      y: 3,
      width: 2,
      height: 3,
    });
    expect(viewportClip({ x: -5, y: -5, width: 7, height: 7 }, frame(10, 10))).toEqual({
      x: 0,
      y: 0,
      width: 2,
      height: 2,
    });
    expect(viewportClip({ x: 11, y: 0, width: 2, height: 2 }, frame(10, 10))).toBeUndefined();
    expect(viewportClip({ x: 0, y: 0, width: 2, height: 2 }, undefined)).toBeUndefined();
  });
  it("crops a viewport frame to the clip's own bytes", () => {
    const wide = frame(2, 2, new Uint8Array([1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4]));
    expect([...cropOf(wide, { x: 1, y: 1, width: 1, height: 1 }).data]).toEqual([4, 4, 4, 4]);
    expect(cropOf(wide, { x: 0, y: 0, width: 2, height: 1 }).data.length).toBe(8);
  });
});
describe("clusters and boxes", () => {
  it("groups changed pixels by the cluster cell, with exact extents", () => {
    const before = frame(CLUSTER_CELL * 2, 1);
    const after = paint(paint(before, 1, 0, 5), 2, 0, 5);
    const cells = changedCells(before, after);
    expect([...cells.keys()]).toEqual(["0,0"]);
    expect(cells.get("0,0")).toEqual({ left: 1, top: 0, right: 2, bottom: 0 });
    expect(changedCells(frame(1, 1), frame(2, 1)).get("0,0")).toEqual({
      left: 0,
      top: 0,
      right: 1,
      bottom: 1,
    });
  });
  it("stretches a cell's extents, folds a box, and makes one cluster of neighbours", () => {
    expect(stretch(undefined, 2, 3)).toEqual({ left: 2, top: 3, right: 2, bottom: 3 });
    expect(stretch({ left: 1, top: 1, right: 2, bottom: 2 }, 0, 4)).toEqual({
      left: 0,
      top: 1,
      right: 2,
      bottom: 4,
    });
    const box = { left: 5, top: 5, right: 5, bottom: 5 };
    fold(box, { left: 1, top: 7, right: 3, bottom: 9 });
    expect(box).toEqual({ left: 1, top: 5, right: 5, bottom: 9 });
    const cells = new Map([
      ["0,0", { left: 0, top: 0, right: 0, bottom: 0 }],
      ["1,1", { left: 25, top: 25, right: 25, bottom: 25 }],
      ["5,5", { left: 130, top: 130, right: 130, bottom: 130 }],
    ]);
    expect(clustersOf(cells)).toEqual([
      { left: 0, top: 0, right: 25, bottom: 25 },
      { left: 130, top: 130, right: 130, bottom: 130 },
    ]);
    expect(growCluster("5,5", cells, new Set())).toEqual({
      left: 130,
      top: 130,
      right: 130,
      bottom: 130,
    });
  });
  it("makes a step's boxes and carries the first step each started on", () => {
    const before = frame(4, 1);
    const after = paint(paint(before, 0, 0, 1), 3, 0, 1);
    // Both pixels fall in one 24 px cluster cell, so one connected cluster holds them both.
    expect(stepBoxes(before, after)).toEqual([{ left: 0, top: 0, right: 3, bottom: 0 }]);
    const boxes = changedBoxes([before, after, paint(after, 0, 0, 2)]);
    expect(boxes.map((one) => one.last)).toEqual([1, 2]);
    expect(boxes[0]?.first).toBe(1);
    expect(stepClusters([before, after], 1, undefined)[0]?.first).toBe(1);
    expect(stepClusters([before, after], 1, 3)[0]?.first).toBe(3);
  });
});
describe("layout attribution", () => {
  it("unions an element's boxes across the frames, and picks the smallest holder", () => {
    expect(mergeOne(undefined, layout("a", 0, 0, 4, 4))).toEqual(layout("a", 0, 0, 4, 4));
    const merged = mergeOne(layout("a", 0, 0, 1, 1), layout("a", 2, 2, 3, 3));
    expect(merged.box).toEqual({ left: 0, top: 0, right: 3, bottom: 3 });
    expect(
      union({ left: 0, top: 0, right: 1, bottom: 1 }, { left: 2, top: 2, right: 3, bottom: 3 }),
    ).toEqual({
      left: 0,
      top: 0,
      right: 3,
      bottom: 3,
    });
    const layouts = [[layout("big", 0, 0, 100, 100), layout("small", 1, 1, 5, 5)]];
    expect(framesAround(layouts, 0).map((one) => one.selector)).toEqual(["big", "small"]);
    expect(coverageOf(layouts, 0).size).toBe(2);
    expect(attributeCluster({ left: 2, top: 2, right: 3, bottom: 3 }, 0, layouts, 1)).toEqual({
      selector: "small",
      changed: true,
      allow: null,
    });
  });
  it("falls back to the smallest overlap, then to the page", () => {
    expect(
      overlapped([layout("a", 0, 0, 1, 1), layout("b", 5, 5, 9, 9)], {
        left: 6,
        top: 6,
        right: 7,
        bottom: 7,
      }),
    ).toEqual({ selector: "b", changed: true, allow: null });
    expect(overlapped([], { left: 0, top: 0, right: 1, bottom: 1 })).toEqual({
      selector: "body",
      changed: true,
      allow: null,
    });
    expect(attributeCluster({ left: 500, top: 500, right: 501, bottom: 501 }, 0, [[]], 1)).toEqual({
      selector: "body",
      changed: true,
      allow: null,
    });
  });
  it("holds with the tolerance, overlaps both ways, and never counts a negative area", () => {
    const box = { left: 10, top: 10, right: 20, bottom: 20 };
    expect(holds({ left: 10 - CLUSTER_TOLERANCE, top: 10, right: 20, bottom: 20 }, box)).toBe(true);
    expect(holds({ left: 11, top: 11, right: 19, bottom: 19 }, box)).toBe(true);
    expect(holds({ left: 10, top: 10, right: 20, bottom: 20 - CLUSTER_TOLERANCE - 1 }, box)).toBe(
      false,
    );
    expect(overlaps(box, { left: 19, top: 19, right: 30, bottom: 30 })).toBe(true);
    expect(across(box, { left: 20, top: 0, right: 30, bottom: 30 })).toBe(false);
    expect(down(box, { left: 0, top: 20, right: 30, bottom: 30 })).toBe(false);
    expect(area({ left: 3, top: 0, right: 1, bottom: 0 })).toBe(0);
    expect(area({ left: 0, top: 0, right: 4, bottom: 3 })).toBe(12);
  });
  it("scales screenshot pixels to CSS pixels", () => {
    expect(scaleOf([], { width: 640 })).toBe(1);
    expect(scaleOf([frame(0, 1)], { width: 640 })).toBe(1);
    expect(scaleOf([frame(320, 1)], { width: 640 })).toBe(2);
    expect(scaleBox({ left: 1, top: 2, right: 3, bottom: 4 }, 2)).toEqual({
      left: 2,
      top: 4,
      right: 6,
      bottom: 8,
    });
  });
  it("marks one cell and grows its cluster from a neighbour", () => {
    const cells = new Map<string, { left: number; top: number; right: number; bottom: number }>();
    const before = frame(2, 2);
    const after = paint(paint(before, 0, 0, 1), 1, 1, 1);
    markCell(before, after, 0, 0, cells);
    markCell(before, after, 1, 1, cells);
    expect(cells.size).toBe(1);
    const seen = new Set<string>();
    const grown = growCluster("0,0", cells, seen);
    expect(grown).toEqual({ left: 0, top: 0, right: 1, bottom: 1 });
    expect(seen.has("0,0")).toBe(true);
    expect(CLUSTER_CELL).toBe(24);
  });
});

describe("the page viewport", () => {
  it("keeps the viewport a page reports, and a zero one before it lays out", () => {
    expect(viewportOf({ viewportSize: () => ({ width: 640, height: 480 }) })).toEqual({
      width: 640,
      height: 480,
    });
    expect(viewportOf({ viewportSize: () => null })).toEqual({ width: 0, height: 0 });
  });
});
