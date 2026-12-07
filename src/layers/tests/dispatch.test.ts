import { symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cfg } from "../../gate/testkit.ts";
import type { LayerContext, LayerResult } from "../../gate/types.ts";
import { cleanTemp, tempDir } from "../../laws/probe/testkit.ts";
import { testsLayer } from "./index.ts";

/**
 * Which run gate 2 makes. Each case stops at the first thing that run asks for; the shard and join runs themselves
 * are held by their own tests.
 */

afterAll(cleanTemp);

const REPO = resolve(import.meta.dirname, "../../..");

interface Seen {
  readonly result: LayerResult;
  /** The Vitest subcommand of every process the layer started. */
  readonly asked: readonly string[];
}

/** Gate 2 where nothing it starts ever finishes. */
async function layer(over: Partial<LayerContext>): Promise<Seen> {
  const cwd = tempDir();
  symlinkSync(join(REPO, "node_modules"), join(cwd, "node_modules"));
  const asked: string[] = [];
  const result = await testsLayer.run({
    cwd,
    config: cfg(),
    base: "origin/main",
    enforce: "hard",
    env: {},
    exec: (_command, args) => {
      asked.push(String(args[1]));
      return Promise.resolve({ code: null, stdout: "", stderr: "", failure: "tool-timeout" });
    },
    outDir: join(cwd, ".web-tops", "out"),
    artifacts: new Map(),
    ...over,
  });
  return { result, asked };
}

const rules = ({ result }: Seen): string[] => result.findings.map((finding) => finding.rule);

describe("gate 2 under --shard and --join", () => {
  it("lists the test files first under --shard", async () => {
    const seen = await layer({ shard: { index: 1, count: 1 } });
    expect(seen.asked).toEqual(["list"]);
    expect(rules(seen)).toEqual(["tool-timeout"]);
  });

  it("refuses a join that was not given the shards' tests, running nothing", async () => {
    const seen = await layer({ joinDir: "shards" });
    expect(seen.asked).toEqual([]);
    expect(rules(seen)).toEqual(["tests-join-missing"]);
  });

  it("lists the test files itself under --join with the shards' tests", async () => {
    const seen = await layer({ joinDir: "shards", testsJoinDir: "partials" });
    expect(seen.asked).toEqual(["list"]);
  });

  it("takes the joined path when only the shards' tests are given", async () => {
    const seen = await layer({ testsJoinDir: "partials" });
    expect(seen.asked).toEqual(["list"]);
  });
  it("runs the whole suite otherwise", async () => {
    const seen = await layer({});
    expect(seen.asked).toEqual(["run"]);
  });
});
