import { describe, expect, it } from "vitest";
import { parseConfig } from "./validate.ts";
import { runSemanticChecks } from "./semantic.ts";
import {
  coverageIncludesOf,
  coverageScopeOf,
  testsExcludesOf,
  testsIncludesOf,
  testsScopeOf,
} from "./scope-defaults.ts";
import { containing, objectLike } from "./test-support.ts";
import { PROTOCOL } from "./protocol.ts";

const HEAD = `protocol: "${PROTOCOL}"\nversion: "1"\npackage: fixture\nclass: ts-library\n`;

function parsed(extra: string) {
  const read = parseConfig(`${HEAD}${extra}`);
  if (!read.ok) throw new Error(JSON.stringify(read.problems));
  return read.value;
}

function semantic(extra: string) {
  return runSemanticChecks(parsed(extra), { cwd: "/tmp", today: "2026-12-20" });
}

function gatesOf(extra: string) {
  const gates = parsed(extra).gates;
  if (gates === undefined) throw new Error("fixture has no gates");
  return gates;
}

describe("scope config schema", () => {
  it("accepts includes and test excludes as non-empty relative glob lists", () => {
    const config = parsed(
      'gates:\n  tests:\n    include: ["test/**/*.ts"]\n    exclude: ["src/**/*.spec.ts"]\n  coverage:\n    include: ["*.{ts,tsx}"]\n',
    );
    expect(config).toMatchObject({
      gates: {
        tests: { include: ["test/**/*.ts"], exclude: ["src/**/*.spec.ts"] },
        coverage: { include: ["*.{ts,tsx}"] },
      },
    });
  });

  it.each([
    ["coverage/include", "gates:\n  coverage:\n    include: []\n"],
    ["tests/include", "gates:\n  tests:\n    include: []\n"],
    ["tests/exclude", "gates:\n  tests:\n    exclude: []\n"],
    ["coverage/include", 'gates:\n  coverage:\n    include: ["src/**", "src/**"]\n'],
    ["tests/include", 'gates:\n  tests:\n    include: ["/abs/**"]\n'],
    ["tests/exclude", 'gates:\n  tests:\n    exclude: ["../outside/**"]\n'],
  ])("refuses invalid %s schema value", (field, extra) => {
    const result = parseConfig(`${HEAD}${extra}`);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems[0]?.pointer).toContain(`/gates/${field}`);
    }
  });
});

describe("scope config defaults and semantic escapes", () => {
  it("fills the coverage and test defaults and merges test excludes onto Vitest defaults", () => {
    const base = parsed("");
    expect(coverageIncludesOf(base)).toEqual(["src/**/*.{ts,tsx}"]);
    expect(testsIncludesOf(base)).toEqual(["**/*.{test,spec}.?(c|m)[jt]s?(x)"]);
    expect(testsExcludesOf(base)).toEqual(["**/node_modules/**", "**/.git/**"]);
    const custom = parsed(
      'gates:\n  coverage:\n    include: ["*.ts", "tools/**/*.ts"]\n  tests:\n    include: ["test/**/*.ts"]\n    exclude: ["src/**/*.spec.ts", "**/node_modules/**"]\n',
    );
    expect(coverageIncludesOf(custom)).toEqual(["*.ts", "tools/**/*.ts"]);
    expect(testsIncludesOf(custom)).toEqual(["test/**/*.ts"]);
    expect(testsExcludesOf(custom)).toEqual([
      "**/node_modules/**",
      "**/.git/**",
      "src/**/*.spec.ts",
    ]);
    expect(semantic("")).toEqual([]);
    expect(semantic('gates:\n  coverage:\n    include: ["*.ts", "tools/**/*.ts"]\n')).toEqual([]);
  });

  it("maps only configured coverage and test scope fields, omitting unset ones", () => {
    expect(coverageScopeOf(undefined)).toEqual({ exclude: [] });
    expect(testsScopeOf(undefined)).toEqual({});
    const includeOnly = gatesOf(
      'gates:\n  coverage:\n    include: ["lib/**/*.ts"]\n  tests:\n    include: ["test/**/*.ts"]\n',
    );
    expect(coverageScopeOf(includeOnly.coverage)).toMatchObject({
      include: ["lib/**/*.ts"],
      exclude: [],
    });
    expect(testsScopeOf(includeOnly.tests)).toMatchObject({ include: ["test/**/*.ts"] });
  });

  it("maps configured test and coverage exclusions and empty scopes", () => {
    const excludeOnly = gatesOf(
      'gates:\n  coverage:\n    exclude:\n      - { glob: "gen/**", reason: "generated" }\n  tests:\n    exclude: ["src/**/*.spec.ts"]\n',
    );
    expect(coverageScopeOf(excludeOnly.coverage)).toMatchObject({
      exclude: [{ glob: "gen/**", reason: "generated" }],
    });
    expect(testsScopeOf(excludeOnly.tests)).toMatchObject({ exclude: ["src/**/*.spec.ts"] });
  });

  it("maps empty gates sections to no explicit include or test exclusion", () => {
    const empty = gatesOf("gates:\n  coverage: {}\n  tests: {}\n");
    expect(coverageScopeOf(empty.coverage)).toEqual({ exclude: [] });
    expect(testsScopeOf(empty.tests)).toEqual({});
  });

  it.each([
    ["/gates/coverage/include/0", 'gates:\n  coverage:\n    include: ["src/{..,ok}/**"]\n'],
    ["/gates/tests/include/0", 'gates:\n  tests:\n    include: ["src/?(..|ok)/**"]\n'],
    ["/gates/tests/exclude/0", 'gates:\n  tests:\n    exclude: ["src/.{.,x}/**"]\n'],
    ["/gates/tests/include/0", 'gates:\n  tests:\n    include: ["C:/abs/**"]\n'],
    ["/gates/tests/exclude/0", 'gates:\n  tests:\n    exclude: ["src\\\\gen\\\\**"]\n'],
  ])("refuses a schema-passing escape at %s", (pointer, extra) => {
    const found = semantic(extra);
    expect(found).toEqual([
      objectLike({
        pointer,
        message: containing("must stay inside the project"),
      }),
    ]);
  });

  it("reports the index of a later bad glob in a configured array", () => {
    const found = semantic('gates:\n  tests:\n    include: ["test/**/*.ts", "src/{..,x}/**"]\n');
    expect(found.map((problem) => problem.pointer)).toEqual(["/gates/tests/include/1"]);
  });
});
