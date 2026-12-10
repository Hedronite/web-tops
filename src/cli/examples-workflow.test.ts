import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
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

const SHARD_ONE = "matrix.shard == 1";
const has = (value: unknown, key: string): boolean => keys(value).includes(key);
const jobOf = (flow: unknown, name: string): unknown => get(get(flow, "jobs"), name);
const stepsOf = (flow: unknown, name: string): unknown[] => items(get(jobOf(flow, name), "steps"));

/** A step may be conditional only as a green example's gate, which runs on the first shard. */
const allowedIf = (step: unknown): boolean =>
  !has(step, "if") ||
  (get(step, "if") === SHARD_ONE && String(get(step, "run")).includes("main.ts gate"));

const shardFaults = (flow: unknown): string[] => [
  ...(has(jobOf(flow, "examples-shard"), "if") ? ["examples-shard: the job has no if:"] : []),
  ...(stepsOf(flow, "examples-shard").every(allowedIf)
    ? []
    : ["examples-shard: the one if: on a step is a green example's gate, on shard 1"]),
];

const joinFaults = (flow: unknown): string[] =>
  get(jobOf(flow, "examples"), "if") === "${{ always() }}" &&
  !stepsOf(flow, "examples").some((step) => has(step, "if"))
    ? []
    : ["examples: the one if: is the job's always()"];

/** Tolerated, a failed step or shard reads as a success to whatever needs it, and the join passes over it. */
const toleratedFaults = (flow: unknown): string[] =>
  ["examples-shard", "examples"]
    .flatMap((name) => [jobOf(flow, name), ...stepsOf(flow, name)])
    .some((part) => has(part, "continue-on-error"))
    ? ["no job or step sets continue-on-error"]
    : [];

const conditionFaults = (flow: unknown): string[] => [
  ...shardFaults(flow),
  ...joinFaults(flow),
  ...toleratedFaults(flow),
];

describe("the examples workflow's conditions let nothing be skipped or forgiven", () => {
  const text = (): string => read(".github/workflows/web-tops-examples.yml");
  const PLANTS_STEP = "      - run: bash fixtures/plants/run.sh";
  const SHARD_RUNNER = "    runs-on: ${{ matrix.os }}\n";
  const JOIN_LIMIT = "    timeout-minutes: 5\n";
  const TOLERATED = ["no job or step sets continue-on-error"];
  const JOB_IF = ["examples-shard: the job has no if:"];
  const STEP_IF = ["examples-shard: the one if: on a step is a green example's gate, on shard 1"];

  it("holds in the workflow as it is", () => {
    expect(conditionFaults(workflow())).toEqual([]);
  });

  it.each([
    [
      "the plants step runs on one shard only",
      PLANTS_STEP,
      "      - if: matrix.shard == 1\n        run: bash fixtures/plants/run.sh",
      STEP_IF,
    ],
    [
      "the plants step continues on error",
      PLANTS_STEP,
      "      - continue-on-error: true\n        run: bash fixtures/plants/run.sh",
      TOLERATED,
    ],
    [
      "the shard job continues on error, so the join reads success",
      SHARD_RUNNER,
      `    continue-on-error: true\n${SHARD_RUNNER}`,
      TOLERATED,
    ],
    [
      "the shard job gains an if:",
      SHARD_RUNNER,
      `    if: \${{ github.event_name == 'push' }}\n${SHARD_RUNNER}`,
      JOB_IF,
    ],
    [
      "the join continues on error",
      JOIN_LIMIT,
      `    continue-on-error: true\n${JOIN_LIMIT}`,
      TOLERATED,
    ],
    [
      "a green example's gate is forgiven",
      "      - if: matrix.shard == 1\n        run: bun ../../src/cli/main.ts gate --max-tier 1\n        working-directory: examples/web-app\n",
      "      - if: matrix.shard == 1\n        continue-on-error: true\n        run: bun ../../src/cli/main.ts gate --max-tier 1\n        working-directory: examples/web-app\n",
      TOLERATED,
    ],
    [
      "an install step becomes conditional",
      "      - run: bunx playwright install --with-deps chromium\n",
      "      - if: matrix.shard == 1\n        run: bunx playwright install --with-deps chromium\n",
      STEP_IF,
    ],
    [
      "the join loses its if:",
      "    if: ${{ always() }}\n",
      "",
      ["examples: the one if: is the job's always()"],
    ],
  ])("goes red when %s", (_plant, from, to, faults) => {
    expect(text().split(from)).toHaveLength(2);
    expect(conditionFaults(parse(text().replace(from, () => to)))).toEqual(faults);
  });
});

const GATE = "bun ../../src/cli/main.ts gate --max-tier 1";
const gateStep = (example: string): unknown => ({
  if: SHARD_ONE,
  run: GATE,
  "working-directory": `examples/${example}`,
});

/** The two steps that gate the green examples are these, each whole: nothing in or beside its run forgives a failure. */
const gateFaults = (flow: unknown): string[] =>
  isDeepStrictEqual(
    stepsOf(flow, "examples-shard").filter((step) =>
      String(get(step, "run")).includes("main.ts gate"),
    ),
    [gateStep("astro-site"), gateStep("web-app")],
  )
    ? []
    : ["examples-shard: the green examples' two gate steps are as written"];

const SYSTEMS = ["ubuntu-latest", "macos-latest"];
const SHARDS = [1, 2];
const sorted = (value: unknown): string[] => [...keys(value)].sort();
const shardMatrix = (flow: unknown): unknown =>
  get(get(jobOf(flow, "examples-shard"), "strategy"), "matrix");

/** An include may add plants to a leg that is there, never make one or replace one. */
const addsOnly = (entry: unknown): boolean =>
  isDeepStrictEqual(sorted(entry), ["plants", "shard"]) &&
  SHARDS.some((shard) => shard === get(entry, "shard"));

const keyFaults = (flow: unknown): string[] =>
  isDeepStrictEqual(sorted(shardMatrix(flow)), ["include", "os", "shard"])
    ? []
    : ["examples-shard: the matrix is os, shard and include alone"];

const listFaults = (flow: unknown): string[] =>
  isDeepStrictEqual(
    [get(shardMatrix(flow), "os"), get(shardMatrix(flow), "shard")],
    [SYSTEMS, SHARDS],
  )
    ? []
    : ["examples-shard: both systems and both shards"];

const includeFaults = (flow: unknown): string[] =>
  items(get(shardMatrix(flow), "include")).every(addsOnly)
    ? []
    : ["examples-shard: an include adds plants to a listed shard and nothing else"];

/** The legs are every system with every shard: nothing excluded, narrowed, or made by an include. */
const legFaults = (flow: unknown): string[] => [
  ...keyFaults(flow),
  ...listFaults(flow),
  ...includeFaults(flow),
];

describe("the examples workflow's gates and legs are pinned", () => {
  const text = (): string => read(".github/workflows/web-tops-examples.yml");
  const faults = (flow: unknown): string[] => [...gateFaults(flow), ...legFaults(flow)];
  const GATES = ["examples-shard: the green examples' two gate steps are as written"];
  const KEYS = ["examples-shard: the matrix is os, shard and include alone"];
  const LISTS = ["examples-shard: both systems and both shards"];
  const INCLUDES = ["examples-shard: an include adds plants to a listed shard and nothing else"];
  const runOf = (example: string): string =>
    `        run: ${GATE}\n        working-directory: examples/${example}\n`;
  const forgiven = (example: string, run: string): readonly [string, string] => [
    runOf(example),
    `        run: ${run}\n        working-directory: examples/${example}\n`,
  ];
  const block = (lines: readonly string[]): string =>
    `|\n${lines.map((line) => `          ${line}`).join("\n")}`;

  it("hold in the workflow as it is", () => {
    expect(faults(workflow())).toEqual([]);
  });

  describe.each(["astro-site", "web-app"])("the %s gate step", (example) => {
    it.each([
      ["|| true", `${GATE} || true`],
      ["; exit 0", `${GATE}; exit 0`],
      ["set +e", block(["set +e", GATE])],
      ["a trailing comment", block([`${GATE} # forgiven`])],
      ["a second line", block([GATE, "true"])],
    ])("goes red with %s", (_form, run) => {
      const [from, to] = forgiven(example, run);
      expect(text().split(from)).toHaveLength(2);
      expect(faults(parse(text().replace(from, () => to)))).toEqual(GATES);
    });
  });

  it.each([
    [
      "an exclude drops a leg",
      "        include:\n",
      "        exclude:\n          - os: macos-latest\n            shard: 2\n        include:\n",
      KEYS,
    ],
    [
      "an include carries an os",
      "          - shard: 2\n",
      "          - shard: 2\n            os: ubuntu-latest\n",
      INCLUDES,
    ],
    [
      "an include makes a new shard",
      "        include:\n",
      "        include:\n          - shard: 3\n            plants: w20-invalid-html\n",
      INCLUDES,
    ],
    [
      "a system is dropped",
      "        os: [ubuntu-latest, macos-latest]\n        shard: [1, 2]\n",
      "        os: [ubuntu-latest]\n        shard: [1, 2]\n",
      LISTS,
    ],
    ["a shard is dropped", "        shard: [1, 2]\n", "        shard: [1]\n", [...LISTS]],
  ])("goes red when %s", (_plant, from, to, expected) => {
    expect(text().split(from)).toHaveLength(2);
    expect(faults(parse(text().replace(from, () => to)))).toEqual(expected);
  });
});
