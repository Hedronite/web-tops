import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { assignShards, canonical, hashFiles, readTimings } from "./split.ts";

const FILES = ["src/a.test.ts", "src/b.test.ts", "src/c.test.ts", "src/d.test.ts"];
const TIMINGS = { "src/a.test.ts": 10, "src/b.test.ts": 6, "src/c.test.ts": 5, "src/d.test.ts": 1 };
const NEW = ["src/new-one.test.ts", "src/new-two.test.ts", "src/new-three.test.ts"];

const hashed = (file: string, count: number): number =>
  createHash("sha256").update(file).digest().readUInt32BE(0) % count;

describe("which test files each shard runs", () => {
  it("gives the longest first, each to the shard with the least recorded time", () => {
    expect(assignShards(FILES, 2, TIMINGS)).toEqual([
      ["src/a.test.ts", "src/d.test.ts"],
      ["src/b.test.ts", "src/c.test.ts"],
    ]);
  });

  it("counts each file's loading too, so files that record nothing do not all land together", () => {
    const tiny = Object.fromEntries(["b", "c", "d", "e", "f", "g", "h"].map((name) => [name, 0]));
    expect(assignShards(["a", ...Object.keys(tiny)], 2, { a: 3, ...tiny })).toEqual([
      ["a", "e", "g"],
      ["b", "c", "d", "f", "h"],
    ]);
  });

  it("goes by the recorded time, not the path order", () => {
    const timings = { "a.test.ts": 1, "b.test.ts": 1, "c.test.ts": 9 };
    expect(assignShards(Object.keys(timings), 2, timings)).toEqual([
      ["c.test.ts"],
      ["a.test.ts", "b.test.ts"],
    ]);
  });

  it("is the same whatever order the files arrive in, and a file listed twice is given once", () => {
    const turned = [...FILES].reverse().concat("src/b.test.ts");
    expect(assignShards(turned, 3, TIMINGS)).toEqual(assignShards(FILES, 3, TIMINGS));
  });

  it.each([1, 2, 3, 4])("puts every file in exactly one of %i shards", (count) => {
    const all = [...FILES, ...NEW];
    const shards = assignShards(all, count, TIMINGS);
    expect(shards).toHaveLength(count);
    expect(shards.flat().sort()).toEqual([...all].sort());
  });

  it("places a file with no record by its path's hash, whatever else is there", () => {
    const alone = assignShards(NEW, 4, {});
    const among = assignShards([...FILES, ...NEW], 4, TIMINGS);
    for (const file of NEW) {
      const expected = hashed(file, 4);
      expect(alone[expected]).toContain(file);
      expect(among[expected]).toContain(file);
    }
  });

  it("does not take a record from the object's prototype", () => {
    const shards = assignShards(["constructor"], 4, {});
    expect(shards[hashed("constructor", 4)]).toEqual(["constructor"]);
  });

  it("leaves a shard empty when there are fewer files than shards", () => {
    expect(assignShards(["a"], 3, { a: 1 })).toEqual([["a"], [], []]);
  });

  it("hashes a set, not a list", () => {
    expect(hashFiles(["b", "a", "a"])).toBe(hashFiles(["a", "b"]));
    expect(hashFiles(["a"])).not.toBe(hashFiles(["a", "b"]));
    expect(hashFiles(["ab"])).not.toBe(hashFiles(["a", "b"]));
    expect(canonical(["b", "A", "a", "b"])).toEqual(["A", "a", "b"]);
  });
});

describe("the timings manifest", () => {
  it("reads seconds by file", () => {
    expect(readTimings('{"from":"a run","seconds":{"a":1.5,"b":0}}')).toEqual({ a: 1.5, b: 0 });
  });

  it("drops an entry that is not a time", () => {
    expect(readTimings('{"seconds":{"a":-1,"b":"2","c":null,"d":1e999,"e":2}}')).toEqual({ e: 2 });
  });

  it.each([undefined, "", "not json", "null", "[]", '{"seconds":3}', '{"seconds":null}', "{}"])(
    "is empty for %s, which only makes the shards less even",
    (text) => {
      expect(readTimings(text)).toEqual({});
    },
  );
});
