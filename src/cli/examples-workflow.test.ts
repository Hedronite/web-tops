import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { get, keys } from "../config/test-support.ts";

// The examples workflow splits the planted defects over shards. A plant left out of every list would never run, and
// nothing would say so, so the lists are held to the plants that exist.

const root = resolve(import.meta.dirname, "../..");
const read = (path: string): string => readFileSync(join(root, path), "utf8");
const workflow = (): unknown => parse(read(".github/workflows/web-tops-examples.yml"));
const job = (name: string): unknown => get(get(workflow(), "jobs"), name);
const matrix = (name: string): unknown => get(get(job(name), "strategy"), "matrix");
const items = (value: unknown): unknown[] => keys(value).map((index) => get(value, index));
const words = (text: unknown): string[] => String(text).trim().split(/\s+/u);

const included = (): unknown[] => items(get(matrix("examples-shard"), "include"));
const listed = (): string[] => included().flatMap((entry) => words(get(entry, "plants")));

/** The plants `run.sh` runs when it is given none. */
const allOfRunner = (): string[] =>
  words(/^ALL="([^"]*)"$/mu.exec(read("fixtures/plants/run.sh"))?.[1]);

const patches = (): string[] =>
  readdirSync(join(root, "fixtures/plants"))
    .filter((name) => name.endsWith(".patch"))
    .map((name) => name.slice(0, -".patch".length));

describe("the examples workflow's plant shards", () => {
  it("list every plant, each once", () => {
    expect([...listed()].sort()).toEqual([...allOfRunner()].sort());
    expect(new Set(listed()).size).toBe(listed().length);
  });

  it("and the runner's list is every patch there is", () => {
    expect([...allOfRunner()].sort()).toEqual(patches().sort());
  });

  it("give every shard of the matrix a list, which is what its run step is given", () => {
    expect(included().map((entry) => get(entry, "shard"))).toEqual(
      items(get(matrix("examples-shard"), "shard")),
    );
    const runs = items(get(job("examples-shard"), "steps")).map((step) => get(step, "run"));
    expect(runs).toContain("bash fixtures/plants/run.sh ${{ matrix.plants }}");
  });

  it("run on both OS legs, and let each shard finish", () => {
    expect(get(matrix("examples-shard"), "os")).toEqual(["ubuntu-latest", "macos-latest"]);
    expect(get(get(job("examples-shard"), "strategy"), "fail-fast")).toBe(false);
  });

  it("gate both green examples in the first shard", () => {
    const gates = items(get(job("examples-shard"), "steps")).filter((step) =>
      String(get(step, "run")).includes("main.ts gate"),
    );
    expect(gates.map((step) => [get(step, "if"), get(step, "working-directory")])).toEqual([
      ["matrix.shard == 1", "examples/astro-site"],
      ["matrix.shard == 1", "examples/web-app"],
    ]);
  });
});

describe("the examples join", () => {
  it("keeps the two check names, from a matrix over the OS alone", () => {
    expect(keys(matrix("examples"))).toEqual(["os"]);
    expect(get(matrix("examples"), "os")).toEqual(["ubuntu-latest", "macos-latest"]);
    expect(keys(job("examples"))).not.toContain("name");
  });

  // Skipped, the join reports no red check: its names go missing, or a skip counts as passed. So it runs.
  it("runs even after a failed shard, and fails unless every shard passed", () => {
    expect(get(job("examples"), "needs")).toEqual(["examples-shard"]);
    expect(get(job("examples"), "if")).toBe("${{ always() }}");
    expect(items(get(job("examples"), "steps"))).toEqual([
      { run: 'test "${{ needs.examples-shard.result }}" = success' },
    ]);
  });
});
