import { describe, expect, it } from "vitest";
import { isReport } from "./report.ts";
const row = { selector: "div.gallery", right: 420, width: 400, exempt: null };
const facts = { settled: true, scrollWidth: 420, clientWidth: 320, overflow: [row] };
const validCell = {
  route: "/",
  width: 320,
  height: 900,
  reducedMotion: false,
  theme: null,
  status: 200,
  agreed: true,
  renders: [facts, facts],
};
const wellFormed = {
  version: 1,
  exempt: [{ selector: "table", reason: "may scroll" }],
  cells: [validCell],
};
/** The same object without one key, built without a delete. */
const omit = (target: Record<string, unknown>, key: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(target).filter(([name]) => name !== key));
const reportWith = (cell: unknown): unknown => ({ ...wellFormed, cells: [cell] });
const cellWith = (patch: Record<string, unknown>): unknown =>
  reportWith({ ...validCell, ...patch });
const factsWith = (patch: Record<string, unknown>): unknown =>
  cellWith({
    renders: [
      { ...facts, ...patch },
      { ...facts, ...patch },
    ],
  });
const rowWith = (patch: Record<string, unknown>): unknown =>
  factsWith({ overflow: [{ ...row, ...patch }] });
/** A facts row replaced outright, for the cases that take a field away. */
const factsAs = (patched: Record<string, unknown>): unknown =>
  cellWith({ renders: [patched, patched] });
const rowAs = (rows: readonly unknown[]): unknown => factsAs({ ...facts, overflow: rows });
describe("G2 the render report is read strictly", () => {
  it("accepts the report the rig writes, with or without cells, and a row that names its exemption", () => {
    expect(isReport(wellFormed)).toBe(true);
    expect(isReport({ ...wellFormed, cells: [] })).toBe(true);
    expect(isReport(rowWith({ exempt: "table" }))).toBe(true);
  });
  it.each([
    ["another version", { ...wellFormed, version: 2 }],
    ["a version as text", { ...wellFormed, version: "1" }],
    ["no version", { cells: [validCell] }],
    ["no exempt list", { version: 1, cells: [validCell] }],
    ["no cells", { version: 1, exempt: [] }],
    ["a report that is not an object", "not a report"],
    ["a cell that is not an object", reportWith("cell")],
    ["an exemption without a reason", { ...wellFormed, exempt: [{ selector: "table" }] }],
  ])("rejects %s", (_label, value) => {
    expect(isReport(value)).toBe(false);
  });
  it.each([
    ["no route", reportWith(omit(validCell, "route"))],
    ["a route as a number", cellWith({ route: 1 })],
    ["no width", reportWith(omit(validCell, "width"))],
    ["a width as text", cellWith({ width: "320" })],
    ["no status", reportWith(omit(validCell, "status"))],
    ["no agreed", reportWith(omit(validCell, "agreed"))],
    ["agreed as text", cellWith({ agreed: "yes" })],
  ])("rejects a cell with %s", (_label, value) => {
    expect(isReport(value)).toBe(false);
  });
  it.each([
    ["one render", cellWith({ renders: [facts] })],
    ["three renders", cellWith({ renders: [facts, facts, facts] })],
    ["no renders", reportWith(omit(validCell, "renders"))],
    ["a render that is not an object", cellWith({ renders: ["render", "render"] })],
    ["the second render broken", cellWith({ renders: [facts, { ...facts, settled: undefined }] })],
  ])("rejects a cell with %s", (_label, value) => {
    expect(isReport(value)).toBe(false);
  });
  it.each([
    ["no settled", factsAs(omit(facts, "settled"))],
    ["settled as text", factsWith({ settled: "yes" })],
    ["no scrollWidth", factsAs(omit(facts, "scrollWidth"))],
    ["a clientWidth as text", factsWith({ clientWidth: "320" })],
    ["no overflow list", factsAs(omit(facts, "overflow"))],
    ["an overflow that is not a list", factsWith({ overflow: "none" })],
  ])("rejects a render with %s", (_label, value) => {
    expect(isReport(value)).toBe(false);
  });
  it.each([
    ["no selector", rowAs([omit(row, "selector")])],
    ["a selector as a number", rowWith({ selector: 1 })],
    ["no right", rowAs([omit(row, "right")])],
    ["a width as text", rowWith({ width: "400" })],
    ["an exempt of the wrong type", rowWith({ exempt: 3 })],
  ])("rejects an overflow row with %s", (_label, value) => {
    expect(isReport(value)).toBe(false);
  });
});
