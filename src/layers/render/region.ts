/** Pixel frames and layout math the render rig reads: Node-side, so Stryker mutates it. */
export interface Frame {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}
export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
export interface Rect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}
export interface Layout {
  readonly selector: string;
  readonly box: Rect;
  readonly allow: unknown;
}
export interface Region {
  readonly selector: string;
  readonly changed: true;
  readonly allow: unknown;
}
export const CLUSTER_CELL = 24;
/** The tolerance a cluster is attributed with, in CSS pixels. */
export const CLUSTER_TOLERANCE = 6;
/** A coordinate and its two neighbours on one axis, in ascending order. */
export const near = (n: number): readonly number[] => [n - 1, n, n + 1];
export const sameSize = (before: Frame, after: Frame): boolean =>
  before.width === after.width && before.height === after.height;
const byteDiffers = (a: Uint8Array, b: Uint8Array, index: number): boolean => a[index] !== b[index];
const differsRgb = (a: Uint8Array, b: Uint8Array, index: number): boolean =>
  byteDiffers(a, b, index) || byteDiffers(a, b, index + 1);
export const differsAt = (a: Uint8Array, b: Uint8Array, index: number): boolean =>
  differsRgb(a, b, index) || byteDiffers(a, b, index + 2);
/** How many RGBA values differ between two frames of the same size; 0 is a still region. */
export function changedPixels(before: Frame, after: Frame): number {
  if (!sameSize(before, after)) return Number.MAX_SAFE_INTEGER;
  let changed = 0;
  const a = before.data;
  const b = after.data;
  let index = 0;
  while (index !== a.length) {
    changed += differsAt(a, b, index) ? 1 : 0;
    index += 4;
  }
  return changed;
}
const byteAt = (data: Uint8Array, index: number): number => data[index] ?? 0;
/** The RGBA word at a byte index, as a number: a crop is a plain array, so no Buffer method is assumed. */
export const colourAt = (data: Uint8Array, index: number): number =>
  (byteAt(data, index) << 24) |
  (byteAt(data, index + 1) << 16) |
  (byteAt(data, index + 2) << 8) |
  byteAt(data, index + 3);
/** Distinct colours, capped: one colour is a clear frame, and a clear frame was never painted. */
export function paintedFrame(frame: Frame): boolean {
  const colours = new Set<number>();
  for (let index = 0; index < frame.data.length; index += 4) {
    colours.add(colourAt(frame.data, index));
    if (colours.size > 1) return true;
  }
  return false;
}
/** The part of a box the viewport shows, or undefined when the element is entirely off screen. */
export function viewportClip(box: Box, frame: Frame | undefined): Box | undefined {
  if (frame === undefined) return undefined;
  const left = Math.max(0, Math.ceil(box.x));
  const top = Math.max(0, Math.ceil(box.y));
  const right = Math.min(frame.width, Math.floor(box.x + box.width));
  const bottom = Math.min(frame.height, Math.floor(box.y + box.height));
  const width = right - left;
  const height = bottom - top;
  return width < 1 || height < 1 ? undefined : { x: left, y: top, width, height };
}
/** A viewport frame cropped to a clip, so media is compared without another screenshot. */
export function cropOf(frame: Frame, clip: Box): Frame {
  const data = new Uint8Array(clip.width * clip.height * 4);
  let row = 0;
  while (row !== clip.height) {
    row += 1;
    const at = row - 1;
    const from = ((clip.y + at) * frame.width + clip.x) * 4;
    data.set(frame.data.subarray(from, from + clip.width * 4), at * clip.width * 4);
  }
  return { width: clip.width, height: clip.height, data };
}
/** The changed cells between two frames, each with the exact extents of the pixels it saw. */
export function changedCells(before: Frame, after: Frame): Map<string, Rect> {
  const cells = new Map<string, Rect>();
  if (!sameSize(before, after)) {
    cells.set("0,0", { left: 0, top: 0, right: before.width, bottom: before.height });
    return cells;
  }
  let y = 0;
  while (y !== before.height) {
    let x = 0;
    while (x !== before.width) {
      markCell(before, after, x, y, cells);
      x += 1;
    }
    y += 1;
  }
  return cells;
}
/** One changed pixel: its cell joins the map and its exact coordinates stretch that cell's extents. */
export function markCell(
  before: Frame,
  after: Frame,
  x: number,
  y: number,
  cells: Map<string, Rect>,
): void {
  if (!differsAt(before.data, after.data, (y * before.width + x) * 4)) return;
  const key = `${String(Math.floor(x / CLUSTER_CELL))},${String(Math.floor(y / CLUSTER_CELL))}`;
  cells.set(key, stretch(cells.get(key), x, y));
}
/** A cell's extents with one more pixel folded in; a new cell starts at that pixel. */
export function stretch(known: Rect | undefined, x: number, y: number): Rect {
  if (known === undefined) return { left: x, top: y, right: x, bottom: y };
  return {
    left: Math.min(known.left, x),
    top: Math.min(known.top, y),
    right: Math.max(known.right, x),
    bottom: Math.max(known.bottom, y),
  };
}
/** The exact pixel box of every connected group of changed cells. */
export function clustersOf(cells: Map<string, Rect>): Rect[] {
  const seen = new Set<string>();
  const boxes: Rect[] = [];
  for (const start of cells.keys()) {
    if (!seen.has(start)) boxes.push(growCluster(start, cells, seen));
  }
  return boxes;
}
/** One connected cluster from its first cell: the exact box its pixels cover. */
export function growCluster(start: string, cells: Map<string, Rect>, seen: Set<string>): Rect {
  const queue = [start];
  const box = { left: Infinity, top: Infinity, right: -1, bottom: -1 };
  // The start is queued once more by its own spread and marked seen there, so no seed is needed.
  while (queue.length > 0) spread(queue.pop() ?? start, cells, seen, queue, box);
  return box;
}
const coordOf = (parts: readonly number[], at: number): number => parts[at] ?? 0;
const queueNeighbour = (
  key: string,
  cells: Map<string, Rect>,
  seen: Set<string>,
  queue: string[],
): void => {
  if (!cells.has(key) || seen.has(key)) return;
  seen.add(key);
  queue.push(key);
};
/** Fold one cell's exact extents into the cluster, and queue the neighbours that join it. */
export function spread(
  cell: string,
  cells: Map<string, Rect>,
  seen: Set<string>,
  queue: string[],
  box: { left: number; top: number; right: number; bottom: number },
): void {
  const parts = cell.split(",").map(Number);
  const one = cells.get(cell);
  if (one !== undefined) fold(box, one);
  queueAround(coordOf(parts, 0), coordOf(parts, 1), cells, seen, queue);
}
/** Queue each of the eight neighbours of one cell, and never the cell itself. */
const queueAround = (
  x: number,
  y: number,
  cells: Map<string, Rect>,
  seen: Set<string>,
  queue: string[],
): void => {
  for (const nearX of near(x)) {
    for (const nearY of near(y)) {
      // The cell itself is queued too; `seen` already holds it, so this cannot loop.
      queueNeighbour(`${String(nearX)},${String(nearY)}`, cells, seen, queue);
    }
  }
};
/** The box grown to hold one cell's extents. */
export const fold = (
  box: { left: number; top: number; right: number; bottom: number },
  one: Rect,
): void => {
  box.left = Math.min(box.left, one.left);
  box.top = Math.min(box.top, one.top);
  box.right = Math.max(box.right, one.right);
  box.bottom = Math.max(box.bottom, one.bottom);
};
export const stepBoxes = (before: Frame, after: Frame): Rect[] =>
  clustersOf(changedCells(before, after));
const smallestOf = (items: readonly Layout[]): Layout | undefined =>
  [...items].sort((one, other) => area(one.box) - area(other.box))[0];
const selectorOrBody = (one: Layout | undefined): string => one?.selector ?? "body";
const allowOf = (one: Layout | undefined): unknown => one?.allow ?? null;
const regionOf = (one: Layout | undefined): Region => ({
  selector: selectorOrBody(one),
  changed: true,
  allow: allowOf(one),
});
/** The smallest element whose box, in either frame of the step, holds the cluster within tolerance. */
export function attributeCluster(
  box: Rect,
  step: number,
  layouts: readonly (readonly Layout[])[],
  scale: number,
): Region {
  const scaled = scaleBox(box, scale);
  const coverage = [...coverageOf(layouts, step).values()];
  const holders = coverage.filter((one) => holds(one.box, scaled));
  if (holders.length === 0) return overlapped(coverage, scaled);
  return regionOf(smallestOf(holders));
}
/** The four layouts that bracket a step: both sides of the frame before it and both sides of the frame. */
export function framesAround(
  layouts: readonly (readonly Layout[])[],
  step: number,
): readonly Layout[] {
  const at = (index: number): readonly Layout[] => layouts[index] ?? [];
  return [...at(step * 2 - 2), ...at(step * 2 - 1), ...at(step * 2), ...at(step * 2 + 1)];
}
/** The smallest non-root element whose box overlaps the cluster, or the page when none does. */
export function overlapped(coverage: readonly Layout[], box: Rect): Region {
  return regionOf(smallestOf(coverage.filter((one) => overlaps(one.box, box))));
}
export const overlaps = (rect: Rect, box: Rect): boolean => across(rect, box) && down(rect, box);
export const across = (rect: Rect, box: Rect): boolean =>
  rect.left < box.right && rect.right > box.left;
export const down = (rect: Rect, box: Rect): boolean =>
  rect.top < box.bottom && rect.bottom > box.top;
/** One entry per element, its box the union of the boxes it held in either frame of the step. */
export function coverageOf(
  layouts: readonly (readonly Layout[])[],
  step: number,
): Map<string, Layout> {
  const coverage = new Map<string, Layout>();
  for (const one of framesAround(layouts, step)) {
    coverage.set(one.selector, mergeOne(coverage.get(one.selector), one));
  }
  return coverage;
}
/** One element's entry, with this frame's box folded into the box it already held. */
export const mergeOne = (known: Layout | undefined, one: Layout): Layout => ({
  selector: one.selector,
  allow: known?.allow ?? one.allow,
  box: known === undefined ? one.box : union(known.box, one.box),
});
/** The box that holds both, so an element that moved between frames is covered by one box. */
export const union = (one: Rect, other: Rect): Rect => ({
  left: Math.min(one.left, other.left),
  top: Math.min(one.top, other.top),
  right: Math.max(one.right, other.right),
  bottom: Math.max(one.bottom, other.bottom),
});
/** Whether a rect holds the cluster, with the tolerance for rounding and transforms. */
export const holds = (rect: Rect, box: Rect): boolean =>
  rect.left <= box.left + CLUSTER_TOLERANCE &&
  rect.top <= box.top + CLUSTER_TOLERANCE &&
  rect.right >= box.right - CLUSTER_TOLERANCE &&
  rect.bottom >= box.bottom - CLUSTER_TOLERANCE;
/** The area a rect covers, which decides the smallest holder. */
export const area = (rect: Rect): number =>
  Math.max(0, rect.right - rect.left) * Math.max(0, rect.bottom - rect.top);
/** Screenshot pixels to CSS pixels: one to one unless the device pixel ratio differs. */
export function scaleOf(samples: readonly Frame[], viewport: { readonly width: number }): number {
  const first = samples.at(0);
  return first === undefined || first.width === 0 ? 1 : viewport.width / first.width;
}
/** A screenshot box in CSS pixels. */
export const scaleBox = (box: Rect, scale: number): Rect => ({
  left: box.left * scale,
  top: box.top * scale,
  right: box.right * scale,
  bottom: box.bottom * scale,
});
/** Every cluster each step changed, in order: the last step decides whether the motion is still going. */
export function changedBoxes(
  samples: readonly Frame[],
): readonly { readonly box: Rect; readonly first: number; readonly last: number }[] {
  const boxes: { box: Rect; first: number; last: number }[] = [];
  for (let index = 1; index < samples.length; index += 1) {
    boxes.push(...stepClusters(samples, index, boxes[0]?.first));
  }
  return boxes;
}
const frameAt = (samples: readonly Frame[], index: number): Frame =>
  samples[index] ?? samples[0] ?? { width: 0, height: 0, data: new Uint8Array() };
/** One step's clusters, each carrying the step the motion started on. */
export function stepClusters(
  samples: readonly Frame[],
  index: number,
  started: number | undefined,
): readonly { readonly box: Rect; readonly first: number; readonly last: number }[] {
  const first = started ?? index;
  return stepBoxes(frameAt(samples, index - 1), frameAt(samples, index)).map((box) => ({
    box,
    first,
    last: index,
  }));
}

/** The viewport a page reports, or a zero one when it has not laid out yet. */
export const viewportOf = (page: {
  readonly viewportSize: () => { width: number; height: number } | null;
}): {
  readonly width: number;
  readonly height: number;
} => page.viewportSize() ?? { width: 0, height: 0 };
