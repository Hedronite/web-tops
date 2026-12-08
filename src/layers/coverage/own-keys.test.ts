import { describe, expect, it } from "vitest";
import { functionCoverage, moduleCoverage } from "./functions.ts";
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
describe("a statement at the function's own end", () => {
  it("is inside it, so the module's share stays whole", () => {
    const entry = {
      fnMap: {
        0: { name: "f", loc: { start: { line: 1, column: 0 }, end: { line: 3, column: 10 } } },
      },
      f: { 0: 1 },
      statementMap: { 0: { start: { line: 3, column: 10 }, end: { line: 3, column: 11 } } },
      s: { 0: 0 },
    };
    expect(moduleCoverage(entry)).toBe(1);
  });
});
describe("functions reported out of source order", () => {
  it("come back in source order", () => {
    const entry = {
      fnMap: {
        0: { name: "late", loc: { start: { line: 5, column: 0 }, end: { line: 6, column: 1 } } },
        1: { name: "early", loc: { start: { line: 1, column: 0 }, end: { line: 2, column: 1 } } },
      },
      f: { 0: 1, 1: 1 },
      statementMap: {
        0: { start: { line: 5, column: 2 }, end: { line: 5, column: 4 } },
        1: { start: { line: 1, column: 2 }, end: { line: 1, column: 4 } },
      },
      s: { 0: 1, 1: 1 },
    };
    expect(functionCoverage({ "a.ts": entry }).map((row) => row.line)).toEqual([1, 5]);
  });
});
describe("functions on one line, reported out of column order", () => {
  it("come back in column order", () => {
    const entry = {
      fnMap: {
        0: { name: "right", loc: { start: { line: 4, column: 20 }, end: { line: 4, column: 30 } } },
        1: { name: "left", loc: { start: { line: 4, column: 2 }, end: { line: 4, column: 10 } } },
      },
      f: { 0: 1, 1: 1 },
      statementMap: {},
      s: {},
    };
    expect(functionCoverage({ "b.ts": entry }).map((row) => row.column)).toEqual([2, 20]);
  });
});
describe("a statement inside one of two disjoint functions", () => {
  it("is outside the module's own share, as the reader defines it", () => {
    const entry = {
      fnMap: {
        0: { loc: { start: { line: 1, column: 0 }, end: { line: 1, column: 20 } } },
        1: { loc: { start: { line: 5, column: 0 }, end: { line: 5, column: 20 } } },
      },
      f: { 0: 1, 1: 1 },
      statementMap: {
        0: { start: { line: 1, column: 2 }, end: { line: 1, column: 6 } },
        1: { start: { line: 3, column: 2 }, end: { line: 3, column: 6 } },
      },
      s: { 0: 1, 1: 0 },
    };
    expect(moduleCoverage(entry)).toBe(0);
  });
});
