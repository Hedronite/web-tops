import { describe, expect, it } from "vitest";
import { functionCoverage } from "./functions.ts";
const ENTRY = {
  fnMap: { 0: { name: "f", loc: { start: { line: 1, column: 0 }, end: { line: 3, column: 1 } } } },
  f: { 0: 1 },
  statementMap: { 0: { start: { line: 2, column: 2 }, end: { line: 2, column: 9 } } },
  s: { 0: 1 },
};
describe("coverage of a file named for a prototype member", () => {
  it("reads each such file's own entry, and never Object.prototype", () => {
    const coverage = Object.fromEntries(
      ["toString", "constructor", "__proto__"].map((name) => [name, ENTRY]),
    );
    const found = functionCoverage(coverage);
    expect(found.map((row) => row.file).sort()).toEqual(["__proto__", "constructor", "toString"]);
    expect(found.every((row) => row.line === 1)).toBe(true);
  });
});
