import { describe, expect, it } from "vitest";
import type { RawFinding } from "../../report/findings.ts";
import { parsePartial, type TestsPartial } from "./partial.ts";
import { hashFiles } from "./split.ts";
import { distinct, verifyMerged, verifyShards, verifyTotal } from "./verify.ts";

const FILES = ["a.test.ts", "b.test.ts", "c.test.ts"];

const partial = (
  shard: number,
  assigned: string[],
  over: Partial<TestsPartial> = {},
): TestsPartial => ({
  shard,
  shards: 2,
  seed: 7,
  all: hashFiles(FILES),
  assigned,
  ran: assigned,
  total: assigned.length,
  findings: [],
  ...over,
});

const FIRST = partial(1, ["a.test.ts", "b.test.ts"]);
const SECOND = partial(2, ["c.test.ts"]);

const rules = (partials: TestsPartial[]): string[] =>
  verifyShards(partials, FILES).map((one) => `${one.rule}: ${one.message}`);

describe("whether the shards add up to the whole tests layer", () => {
  it("accepts every file in exactly one shard, in either order of arrival", () => {
    expect(rules([FIRST, SECOND])).toEqual([]);
    expect(rules([SECOND, FIRST])).toEqual([]);
  });

  it.each([
    [
      "a shard is missing",
      [FIRST],
      "tests-join-shards: the join needs every shard once, and holds: 1/2",
    ],
    [
      "a shard is twice",
      [FIRST, FIRST, SECOND],
      "tests-join-shards: the join needs every shard once, and holds: 1/2 1/2 2/2",
    ],
    ["no shard arrived", [], "tests-join-shards: the join needs every shard once, and holds: none"],
    [
      "the counts disagree",
      [FIRST, partial(2, ["c.test.ts"], { shards: 3 })],
      "tests-join-shards: the join needs every shard once, and holds: 1/2 2/3",
    ],
    [
      "a shard listed other files",
      [FIRST, partial(2, ["c.test.ts"], { all: hashFiles(["c.test.ts"]) })],
      "tests-join-list: shard 2 listed other test files than this checkout has",
    ],
    [
      "a file is given twice",
      [FIRST, partial(2, ["b.test.ts", "c.test.ts"])],
      "tests-join-files: given to two shards: b.test.ts",
    ],
    [
      "a file is dropped",
      [partial(1, ["a.test.ts"]), SECOND],
      "tests-join-files: given to no shard: b.test.ts",
    ],
    [
      "a file is not a test file here",
      [FIRST, partial(2, ["c.test.ts", "z.test.ts"])],
      "tests-join-files: not a test file here: z.test.ts",
    ],
    [
      "a shard ran fewer than it was given",
      [partial(1, ["a.test.ts", "b.test.ts"], { ran: ["a.test.ts"] }), SECOND],
      "tests-join-ran: shard 1 was given 2 files and its results name 1",
    ],
  ])("refuses when %s", (_label, partials, finding) => {
    expect(rules(partials)).toContain(finding);
  });

  it.each([
    ["another file in place of one", ["a.test.ts", "c.test.ts"]],
    ["one file twice", ["a.test.ts", "a.test.ts"]],
  ])("refuses a shard whose results name as many files as it was given but %s", (_label, ran) => {
    expect(rules([partial(1, ["a.test.ts", "b.test.ts"], { ran }), SECOND])).toContain(
      "tests-join-ran: shard 1 was given 2 files and its results name 2",
    );
  });

  it("names three files and counts the rest", () => {
    const many = ["1", "2", "3", "4", "5"];
    const [found] = verifyShards([partial(1, [], { shards: 1, all: hashFiles(many) })], many);
    expect(found?.message).toBe("given to no shard: 1, 2, 3 and 2 more");
  });

  it("names three files with nothing to count after them", () => {
    const three = ["1", "2", "3"];
    const [found] = verifyShards([partial(1, [], { shards: 1, all: hashFiles(three) })], three);
    expect(found?.message).toBe("given to no shard: 1, 2, 3");
  });

  it("marks each refusal as a failure", () => {
    expect(verifyShards([], FILES).map((one) => one.verdict)).toEqual(["fail", "fail"]);
  });

  it("holds the merged count to the shards' sum", () => {
    expect(verifyTotal([FIRST, SECOND], 3)).toEqual([]);
    expect(verifyTotal([FIRST, SECOND], 2)).toMatchObject([
      { rule: "tests-join-total", message: "the merged results count 2 tests, the shards 3" },
    ]);
  });

  it("holds the merged results' files to the checkout's", () => {
    expect(verifyMerged([...FILES].reverse(), FILES)).toEqual([]);
    expect(verifyMerged(["a.test.ts"], FILES)).toMatchObject([
      {
        rule: "tests-join-files",
        message: "the merged results name 1 test files, this checkout has 3",
      },
    ]);
  });

  it("refuses merged results that name as many files as the checkout has, but others", () => {
    expect(verifyMerged(["a.test.ts", "b.test.ts", "z.test.ts"], FILES)).toMatchObject([
      {
        rule: "tests-join-files",
        message: "the merged results name 3 test files, this checkout has 3",
      },
    ]);
  });

  it("reports each finding once, and keeps two that differ", () => {
    const one: RawFinding = {
      tool: "vitest",
      rule: "test-failed",
      verdict: "fail",
      message: "a: no",
      file: "a",
    };
    expect(
      distinct([one, { ...one }, { ...one, file: "b" }, { ...one, message: "b: no" }]),
    ).toHaveLength(3);
  });
});

describe("a shard's partial", () => {
  const good = partial(1, ["a.test.ts"], {
    findings: [{ tool: "vitest", rule: "test-failed", verdict: "fail", message: "no" }],
  });

  it("is read back as written, with a seed or without one", () => {
    expect(parsePartial(JSON.stringify(good))).toEqual(good);
    expect(parsePartial(JSON.stringify({ ...good, seed: null }))).toEqual({ ...good, seed: null });
  });

  it.each([undefined, "", "{", "null", "[]", "{}"])("is nothing for %s", (text) => {
    expect(parsePartial(text)).toBeUndefined();
  });

  it.each([
    ["shard", "1"],
    ["shards", -1],
    ["seed", 1.5],
    ["all", 3],
    ["assigned", "a"],
    ["ran", [1]],
    ["total", null],
    ["findings", {}],
    ["findings", [{ tool: "vitest" }]],
    ["findings", [null]],
  ])("is nothing when %s is %j", (key, value) => {
    expect(parsePartial(JSON.stringify({ ...good, [key]: value }))).toBeUndefined();
  });
});
