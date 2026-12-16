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
const LINUX = "runner.os == 'Linux'";
const has = (value: unknown, key: string): boolean => keys(value).includes(key);
const jobOf = (flow: unknown, name: string): unknown => get(get(flow, "jobs"), name);
const stepsOf = (flow: unknown, name: string): unknown[] => items(get(jobOf(flow, name), "steps"));
const CACHE_ACTION = "actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9";
const APT_RUN = "bash .github/playwright-deps.sh";
const STEP_IF_FAULT =
  "examples-shard: step if:s are only a green example's gate on shard 1 and the Linux cache/apt steps";

const isLinuxAptStep = (step: unknown): boolean =>
  String(get(step, "uses")).startsWith("actions/cache@") || get(step, "run") === APT_RUN;

/** A step is conditional only as a green example's gate on shard 1, or the Linux cache/apt steps. */
const allowedIf = (step: unknown): boolean => {
  if (isLinuxAptStep(step)) return get(step, "if") === LINUX;
  if (get(step, "if") === undefined) return true;
  return get(step, "if") === SHARD_ONE && String(get(step, "run")).includes("main.ts gate");
};

const shardFaults = (flow: unknown): string[] => [
  ...(has(jobOf(flow, "examples-shard"), "if") ? ["examples-shard: the job has no if:"] : []),
  ...(stepsOf(flow, "examples-shard").every(allowedIf) ? [] : [STEP_IF_FAULT]),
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
  const STEP_IF = [STEP_IF_FAULT];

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
      "      - run: bunx playwright install chromium\n",
      "      - if: matrix.shard == 1\n        run: bunx playwright install chromium\n",
      STEP_IF,
    ],
    [
      "the cache step loses its Linux if:",
      "      - if: runner.os == 'Linux'\n        uses: actions/cache@",
      "      - uses: actions/cache@",
      STEP_IF,
    ],
    [
      "the apt step loses its Linux if:",
      "      - if: runner.os == 'Linux'\n        run: bash .github/playwright-deps.sh\n",
      "      - run: bash .github/playwright-deps.sh\n",
      STEP_IF,
    ],
    [
      "the cache step becomes always()",
      "      - if: runner.os == 'Linux'\n        uses: actions/cache@",
      "      - if: ${{ always() }}\n        uses: actions/cache@",
      STEP_IF,
    ],
    [
      "the apt step becomes a shard condition",
      "      - if: runner.os == 'Linux'\n        run: bash .github/playwright-deps.sh\n",
      "      - if: matrix.shard == 1\n        run: bash .github/playwright-deps.sh\n",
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

const CACHE_STEP = {
  if: LINUX,
  uses: CACHE_ACTION,
  with: {
    path: "~/.cache/playwright-apt",
    key: "${{ runner.os }}-playwright-deps-${{ hashFiles('.github/playwright-deps.txt', '.github/playwright-deps.sh') }}",
    "restore-keys": "${{ runner.os }}-playwright-deps-\n",
  },
};
const APT_STEP = { if: LINUX, run: APT_RUN };
const BROWSER_STEP = { run: "bunx playwright install chromium" };
const APT_FAULT =
  "examples-shard: the Linux cache, apt script, and plain Chromium install are as written, in order before the gates and plants";

const isCacheStep = (step: unknown): boolean =>
  String(get(step, "uses")).startsWith("actions/cache@");
const isAptStep = (step: unknown): boolean => get(step, "run") === APT_RUN;
const isBrowserStep = (step: unknown): boolean =>
  String(get(step, "run")).includes("playwright install");
const isGateStep = (step: unknown): boolean => String(get(step, "run")).includes("main.ts gate");
const isPlantsStep = (step: unknown): boolean =>
  String(get(step, "run")).includes("fixtures/plants/run.sh");

/** The cache, Ubuntu apt script and plain browser install: exact fields and exact order before gates and plants. */
const aptFieldsOk = (steps: readonly unknown[]): boolean =>
  isDeepStrictEqual(steps.filter(isCacheStep), [CACHE_STEP]) &&
  isDeepStrictEqual(steps.filter(isAptStep), [APT_STEP]) &&
  isDeepStrictEqual(steps.filter(isBrowserStep), [BROWSER_STEP]);

const stepsOrdered = (
  steps: readonly unknown[],
  markers: readonly ((step: unknown) => boolean)[],
): boolean => {
  const points = markers.map((predicate) => steps.findIndex(predicate));
  return points.every(
    (value, index) => value >= 0 && (index === 0 || (points[index - 1] ?? -1) < value),
  );
};

const aptFaults = (flow: unknown): string[] => {
  const steps = stepsOf(flow, "examples-shard");
  const order = stepsOrdered(steps, [
    isCacheStep,
    isAptStep,
    isBrowserStep,
    isGateStep,
    isPlantsStep,
  ]);
  return aptFieldsOk(steps) && order ? [] : [APT_FAULT];
};

describe("the examples workflow's Playwright apt layer is pinned and ordered", () => {
  const text = (): string => read(".github/workflows/web-tops-examples.yml");
  const APT_FAULT_EXPECTED = [APT_FAULT];
  const CACHE_LINE =
    "      - if: runner.os == 'Linux'\n        uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0\n" +
    "        with:\n" +
    "          path: ~/.cache/playwright-apt\n" +
    "          key: ${{ runner.os }}-playwright-deps-${{ hashFiles('.github/playwright-deps.txt', '.github/playwright-deps.sh') }}\n" +
    "          restore-keys: |\n" +
    "            ${{ runner.os }}-playwright-deps-\n";
  const APT_ONLY =
    "      - if: runner.os == 'Linux'\n        run: bash .github/playwright-deps.sh\n";
  const BROWSER_LINE =
    "      # The built-page layers drive the Chromium of the pinned Playwright.\n" +
    "      - run: bunx playwright install chromium\n";
  const CACHE_APT_BROWSER = CACHE_LINE + APT_ONLY + BROWSER_LINE;
  const BROWSER_FIRST = BROWSER_LINE + CACHE_LINE + APT_ONLY;

  it("holds in the workflow as it is", () => {
    expect(aptFaults(workflow())).toEqual([]);
  });

  it.each([
    [
      "the cache action is unpinned",
      "actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9",
      "actions/cache@v6",
      APT_FAULT_EXPECTED,
    ],
    [
      "the cache path changes",
      "path: ~/.cache/playwright-apt\n",
      "path: ~/other-apt\n",
      APT_FAULT_EXPECTED,
    ],
    [
      "the cache key changes",
      "hashFiles('.github/playwright-deps.txt', '.github/playwright-deps.sh')",
      "hashFiles('.github/playwright-deps.txt')",
      APT_FAULT_EXPECTED,
    ],
    [
      "the restore key changes",
      "            ${{ runner.os }}-playwright-deps-\n",
      "            ${{ runner.os }}-other-\n",
      APT_FAULT_EXPECTED,
    ],
    [
      "the apt script is replaced by inline apt",
      "      - if: runner.os == 'Linux'\n        run: bash .github/playwright-deps.sh\n",
      "      - if: runner.os == 'Linux'\n        run: sudo apt-get update && sudo apt-get install -y xvfb\n",
      APT_FAULT_EXPECTED,
    ],
    [
      "--with-deps is reintroduced",
      "      - run: bunx playwright install chromium\n",
      "      - run: bunx playwright install --with-deps chromium\n",
      APT_FAULT_EXPECTED,
    ],
    [
      "the cache and apt steps move after the browser install",
      CACHE_APT_BROWSER,
      BROWSER_FIRST,
      APT_FAULT_EXPECTED,
    ],
  ])("goes red when %s", (_plant, from, to, faults) => {
    expect(text().split(from)).toHaveLength(2);
    expect(aptFaults(parse(text().replace(from, () => to)))).toEqual(faults);
  });
});
