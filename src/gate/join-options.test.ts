import { describe, expect, it } from "vitest";
import { parseGateArgs } from "./options.ts";

describe("webtops gate --join <dir> parsing and conflict checks", () => {
  it("accepts --join <dir> and --join=<dir> and omits join when absent", () => {
    const spaced = parseGateArgs(["--join", "shards"]);
    expect(spaced).toMatchObject({ ok: true, options: { join: "shards" } });
    const eq = parseGateArgs(["--join=out/shards"]);
    expect(eq).toMatchObject({ ok: true, options: { join: "out/shards" } });
    const absent = parseGateArgs([]);
    expect(absent.ok).toBe(true);
    if (absent.ok) expect("join" in absent.options).toBe(false);
  });

  it.each([
    [["--join"], "--join takes a directory"],
    [["--join="], "--join takes a directory"],
    [["--join", "a", "--join", "b"], "--join is given once"],
    [["--join", "a", "--shard", "1/2"], "--join and --shard cannot be used together"],
    [["--shard", "1/2", "--join", "a"], "--join and --shard cannot be used together"],
    [["--join", "a", "--only", "mutation"], "--join and --only cannot be used together"],
  ])("refuses %j: %s", (argv, error) => {
    expect(parseGateArgs(argv)).toEqual({ ok: false, error });
  });

  it("takes --join-tests beside --join, once, with a directory", () => {
    const both = parseGateArgs(["--join", "shards", "--join-tests=partials"]);
    expect(both).toMatchObject({ ok: true, options: { join: "shards", joinTests: "partials" } });
    const without = parseGateArgs(["--join", "shards"]);
    expect(without.ok && "joinTests" in without.options).toBe(false);
    expect(parseGateArgs(["--join-tests", "partials"])).toEqual({
      ok: false,
      error: "--join-tests needs --join or --only",
    });
    expect(parseGateArgs(["--join", "s", "--join-tests"])).toEqual({
      ok: false,
      error: "--join-tests takes a directory",
    });
    expect(parseGateArgs(["--join", "s", "--join-tests", "a", "--join-tests", "b"])).toEqual({
      ok: false,
      error: "--join-tests is given once",
    });
  });
});

describe("webtops gate --join-tests with one layer", () => {
  it("accepts --join-tests beside --only, with no joined shards", () => {
    const parsed = parseGateArgs(["--join-tests", "dir", "--only", "coverage"]);
    expect(parsed).toMatchObject({ ok: true, options: { joinTests: "dir", only: "coverage" } });
  });
  it.each([
    [["--join-tests", "dir", "--shard", "1/2"], "--join-tests and --shard cannot be used together"],
    [["--join-tests", "dir"], "--join-tests needs --join or --only"],
    [["--join", "dir", "--only", "tests"], "--join and --only cannot be used together"],
  ])("refuses %j: %s", (argv, error) => {
    expect(parseGateArgs(argv)).toEqual({ ok: false, error });
  });
});
