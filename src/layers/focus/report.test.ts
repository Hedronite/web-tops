import { describe, expect, it } from "vitest";
import { isReport } from "./report.ts";
const element = {
  selector: "a#home",
  pixels: 120,
  outline: "auto 1px",
  boxShadow: "none",
  index: 0,
};
const focus = {
  returned: true,
  trap: false,
  tabs: 1,
  first: "a#home",
  elements: [element],
};
const render = { settled: true, scrollWidth: 1280, clientWidth: 1280, overflow: [] };
const validCell = {
  route: "/",
  width: 1280,
  height: 900,
  reducedMotion: false,
  theme: null,
  status: 200,
  agreed: true,
  focus,
  renders: [render, render],
};
const wellFormed = { version: 1, exempt: [], cells: [validCell] };
/** The same object without one key, built without a delete. */
const omit = (target: Record<string, unknown>, key: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(target).filter(([name]) => name !== key));
const reportWith = (cell: unknown): unknown => ({ ...wellFormed, cells: [cell] });
const cellWith = (patch: Record<string, unknown>): unknown =>
  reportWith({ ...validCell, ...patch });
const focusWith = (patch: Record<string, unknown>): unknown =>
  cellWith({ focus: { ...focus, ...patch } });
const focusWithout = (key: string): unknown => cellWith({ focus: omit(focus, key) });
const elementWith = (patch: Record<string, unknown>): unknown =>
  focusWith({ elements: [{ ...element, ...patch }] });
const elementWithout = (key: string): unknown => focusWith({ elements: [omit(element, key)] });
describe("G3 the render report is read strictly for focus", () => {
  it("accepts a walk with a start, a return and its elements, a trap that names its element, a page that reached nothing, and a cell the walk did not cover", () => {
    expect(isReport(wellFormed)).toBe(true);
    expect(isReport(focusWith({ returned: false, trap: true, trapAt: "button#go" }))).toBe(true);
    expect(isReport(focusWith({ returned: false, first: null, elements: [], tabs: 0 }))).toBe(true);
    expect(isReport(cellWith({ focus: undefined }))).toBe(true);
  });
  it("accepts a cell's motion and scheme, and refuses either when it is the wrong kind", () => {
    expect(isReport(cellWith({ reducedMotion: false, theme: "rose-pine" }))).toBe(true);
    expect(isReport(cellWith({ reducedMotion: "no" }))).toBe(false);
    expect(isReport(cellWith({ theme: 5 }))).toBe(false);
  });
  it("accepts the names of elements whose caret could not be hidden, and refuses anything but names", () => {
    expect(isReport(focusWith({ caretBlocked: ["input#pin"] }))).toBe(true);
    expect(isReport(focusWith({ caretBlocked: [] }))).toBe(true);
    expect(isReport(focusWith({ caretBlocked: "input#pin" }))).toBe(false);
    expect(isReport(focusWith({ caretBlocked: [1] }))).toBe(false);
  });
  it("accepts the host a closed root was met on, and refuses a host that is not text", () => {
    expect(isReport(focusWith({ closedShadow: "div#host" }))).toBe(true);
    expect(isReport(focusWith({ closedShadow: 5 }))).toBe(false);
  });
  it("refuses a walk failure that is not text, so a failed walk is never silently read as fine", () => {
    expect(isReport(focusWith({ walkFailed: 5 }))).toBe(false);
    expect(isReport(focusWith({ walkFailed: "CSS.escape is not a function" }))).toBe(true);
  });
  it("refuses a trap index that is not a number, and an orphaned name that is not text", () => {
    expect(
      isReport(focusWith({ returned: false, trap: true, trapAt: "button#go", trapIndex: 1 })),
    ).toBe(true);
    expect(isReport(focusWith({ trapIndex: "1" }))).toBe(false);
    expect(isReport(focusWith({ returned: false, orphanedAfter: "button#one" }))).toBe(true);
    expect(isReport(focusWith({ orphanedAfter: 7 }))).toBe(false);
  });
  it("accepts a walk whose refocus was refused, and refuses a refocus that is not a name", () => {
    expect(isReport(focusWith({ returned: false, refocusLost: "div#host" }))).toBe(true);
    expect(isReport(focusWith({ refocusLost: 7 }))).toBe(false);
  });
  it("accepts a walk that met a frame, and refuses a frame that is not a name", () => {
    expect(isReport(focusWith({ returned: false, frame: "iframe#f" }))).toBe(true);
    expect(isReport(focusWith({ frame: 7 }))).toBe(false);
  });
  it.each([
    ["another version", { ...wellFormed, version: 2 }],
    ["a version as text", { ...wellFormed, version: "1" }],
    ["no version", { cells: [validCell] }],
    ["no cells", { version: 1 }],
    ["a report that is not an object", "not a report"],
    ["a cell that is not an object", { ...wellFormed, cells: ["cell"] }],
  ])("rejects %s", (_label, value) => {
    expect(isReport(value)).toBe(false);
  });
  it.each([
    ["no route", reportWith(omit(validCell, "route"))],
    ["a route as a number", cellWith({ route: 1 })],
    ["no width", reportWith(omit(validCell, "width"))],
    ["a width as text", cellWith({ width: "1280" })],
    ["no status", reportWith(omit(validCell, "status"))],
    ["no agreed", reportWith(omit(validCell, "agreed"))],
    ["agreed as text", cellWith({ agreed: "yes" })],
  ])("rejects a cell with %s", (_label, value) => {
    expect(isReport(value)).toBe(false);
  });
  it.each([
    ["no returned", focusWithout("returned")],
    ["no trap", focusWithout("trap")],
    ["no tabs", focusWithout("tabs")],
    ["tabs as text", focusWith({ tabs: "1" })],
    ["no elements", focusWithout("elements")],
    ["a first that is a number", focusWith({ first: 3 })],
    ["a trapAt that is a number", focusWith({ trapAt: 7 })],
    ["a focus block that is not an object", cellWith({ focus: "walked" })],
  ])("rejects a walk with %s", (_label, value) => {
    expect(isReport(value)).toBe(false);
  });
  it.each([
    ["no selector", elementWithout("selector")],
    ["no outline", elementWithout("outline")],
    ["no boxShadow", elementWithout("boxShadow")],
    ["an outline as a number", elementWith({ outline: 1 })],
    ["no pixels", elementWithout("pixels")],
    ["pixels as text", elementWith({ pixels: "120" })],
  ])("rejects an element with %s", (_label, value) => {
    expect(isReport(value)).toBe(false);
  });
});
