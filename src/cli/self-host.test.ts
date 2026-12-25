import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { ESLint } from "eslint";
import { afterEach, describe, expect, it } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import { toGateConfig } from "../gate/adapter.ts";
import { profileFor } from "../config/profiles.ts";
import { readProject } from "../config/project.ts";
import { at, get, keys, matching } from "../config/test-support.ts";
import { checkConfigFile, parseYaml } from "../config/validate.ts";
import { PROTOCOL, PROTOCOL_MINOR, inProtocolRange } from "../config/protocol.ts";
import { satisfiesNodeRange } from "../lock/node.ts";
import { NODE_RANGE, TOOL_PINS } from "../lock/pins.ts";
import { runDoctorCli } from "./doctor.ts";
import type { Io } from "./io.ts";
import { runLockCli } from "./lock.ts";

const root = resolve(import.meta.dirname, "../..");

function yamlOf(name: string): unknown {
  const parsed = parseYaml(readFileSync(join(root, name), "utf8"));
  expect(parsed.ok, name).toBe(true);
  return parsed.ok ? parsed.value : undefined;
}

describe(`G0c: the kit speaks protocol ${PROTOCOL}`, () => {
  it(`says ${PROTOCOL} in web-tops.yaml, the id PROTOCOL holds, inside the supported range`, () => {
    expect(PROTOCOL).toBe(`${PROTOCOL_MINOR}.0`);
    expect(get(yamlOf("web-tops.yaml"), "protocol")).toBe(PROTOCOL);
    expect(inProtocolRange(get(yamlOf("web-tops.yaml"), "protocol"))).toBe(true);
  });
});

describe("G3c: the kit publishes its exports with publint and attw live", () => {
  it("is named @hedronite/web-tops, is public, sets no skip_private, and the runner maps the exports step on", () => {
    expect(get(pkg, "name")).toBe("@hedronite/web-tops");
    expect(get(pkg, "private")).toBeUndefined();
    expect(get(pkg, "publishConfig")).toEqual({ access: "public" });
    const config = checkConfigFile(join(root, "web-tops.yaml"));
    expect(config.ok).toBe(true);
    if (!config.ok) return;
    expect(at(config.value, ["layers", "package_exports", "skip_private"])).toBeUndefined();
    const project = readProject(root);
    expect(project.isPrivate).toBe(false);
    const steps = get(get(toGateConfig(config.value, project), "hygiene"), "steps");
    expect(get(steps, "package_exports")).toBeUndefined();
  });
});

describe("G7a: the kit's own web-tops.yaml", () => {
  it("passes check as class ts-library under enforce hard", () => {
    const result = checkConfigFile(join(root, "web-tops.yaml"));
    expect(result.ok).toBe(true);
    expect(get(get(result, "value"), "class")).toBe("ts-library");
    expect(get(get(result, "value"), "enforce")).toBe("hard");
  });

  it("holds the kit to the CRAP cap of its class on every function, under hard", () => {
    const config = yamlOf("web-tops.yaml");
    expect(get(at(config, ["gates", "crap"]), "enabled")).not.toBe(false);
    expect(at(config, ["gates", "crap", "cap"])).toBe(4);
    expect(at(config, ["gates", "crap", "cap"])).toBe(profileFor("ts-library")?.crapCap);
    expect(at(config, ["gates", "crap", "scope"])).toBe("all");
  });

  it("keeps every layer that M1 builds on", () => {
    const config = yamlOf("web-tops.yaml");
    for (const gate of ["hygiene", "tests", "coverage"]) {
      expect(get(at(config, ["gates", gate]), "enabled"), gate).not.toBe(false);
    }
    expect(get(at(config, ["layers", "package_exports"]), "enabled")).not.toBe(false);
    expect(at(config, ["layers", "package_exports", "tier"])).toBe(1);
  });

  it("holds the class floor and the TypeScript pin of package.json", () => {
    const config = yamlOf("web-tops.yaml");
    expect(at(config, ["gates", "coverage", "lines_floor"])).toBe(
      profileFor("ts-library")?.linesFloor,
    );
    expect(at(config, ["toolchain", "typescript"])).toBe(pkg.dependencies.typescript);
    expect(get(config, "version")).toBe(pkg.version);
  });

  it.each(["src/**/test-support*.ts", "src/**/testkit.ts"])(
    "excludes the test helper glob %s from coverage, with a reason",
    (glob) => {
      const exclude = at(yamlOf("web-tops.yaml"), ["gates", "coverage", "exclude"]);
      const entries = keys(exclude).map((index) => get(exclude, index));
      const entry = entries.find((candidate) => get(candidate, "glob") === glob);
      expect(entry).toBeDefined();
      expect(get(entry, "reason")).toEqual(matching(/\S/));
    },
  );

  it("keeps the floor in the class profile only: vitest.config.ts sets no threshold", () => {
    // Read as text: loading the config would start Vite in the kit's own directory during the suite.
    expect(readFileSync(join(root, "vitest.config.ts"), "utf8")).not.toContain("thresholds");
  });
});

describe("G7: the lint config holds every function to complexity 4", () => {
  it("sets complexity at error 4 for the kit's source and its tests", async () => {
    const eslint = new ESLint({ cwd: root });
    for (const file of ["src/config/validate.ts", "src/config/validate.test.ts"]) {
      const config: unknown = await eslint.calculateConfigForFile(join(root, file));
      expect(at(config, ["rules", "complexity"]), file).toEqual([2, 4]);
    }
  });
});

describe("R57: the current release", () => {
  const version = pkg.version;
  const text = (name: string): string => readFileSync(join(root, name), "utf8");

  it("has one version in package.json, web-tops.yaml, web-tops.lock and the spec, and is publishable", () => {
    expect(get(yamlOf("web-tops.yaml"), "version")).toBe(version);
    expect(get(yamlOf("web-tops.lock"), "webtops")).toBe(version);
    expect(get(pkg, "private")).toBeUndefined();
    expect(get(pkg, "publishConfig")).toEqual({ access: "public" });
    expect(text("WEB_TOPS.md")).toContain(`| Package version | ${version} (`);
  });

  it("records the current protocol under Unreleased or in the latest dated release entry", () => {
    const changelog = text("CHANGELOG.md");
    const unreleased = changelog.indexOf("## [Unreleased]");
    const release = changelog.search(
      new RegExp(`^## \\[${version}\\] - \\d{4}-\\d{2}-\\d{2}$`, "m"),
    );
    expect(unreleased).toBeGreaterThan(-1);
    expect(release).toBeGreaterThan(unreleased);
    const first = changelog
      .slice(release)
      .split("\n")
      .find((line, i) => i > 0 && line.trim() !== "");
    expect(first).toMatch(
      /^Web-TOPS [0-9]+\.[0-9]+\.[0-9]+ implements protocol [0-9]+\.[0-9]+\.[0-9]+\.(?:\s|$)/,
    );
    const hasUnreleased = changelog.slice(unreleased, release).includes(`### Protocol ${PROTOCOL}`);
    const hasReleased = first?.includes(`implements protocol ${PROTOCOL}`) === true;
    expect(hasUnreleased || hasReleased).toBe(true);
  });

  it("leaves the 0.1.0 entry as history: dated, and implementing protocol 0.2.1", () => {
    const changelog = text("CHANGELOG.md");
    const release = changelog.indexOf("## [0.1.0] - 2026-11-17");
    expect(release).toBeGreaterThan(changelog.indexOf("## [0.2.0]"));
    const first = changelog
      .slice(release)
      .split("\n")
      .find((line, i) => i > 0 && line.trim() !== "");
    expect(first).toMatch(/implements protocol 0\.2\.1/);
  });

  it("says in the README and AGENTS.md that the current version implements its protocol and records the prior releases", () => {
    expect(text("README.md")).toMatch(/this tree implements it/);
    expect(text("README.md")).toContain(`Frozen. Protocol **${PROTOCOL}**;`);
    expect(text("README.md")).toContain("the 0.4.0 release implemented protocol 0.3.0");
    expect(text("README.md")).not.toContain("unreleased (0.0.0)");
    expect(text("AGENTS.md")).toContain(`Version ${version} implements protocol ${PROTOCOL}`);
    expect(text("AGENTS.md")).toContain("the 0.4.0 release implemented protocol 0.3.0");
    expect(text("AGENTS.md")).not.toContain("not yet implemented");
  });

  it("holds one bullet in [0.2.0] for each step G0 to G9, in order", () => {
    const changelog = text("CHANGELOG.md");
    const start = changelog.indexOf("## [0.2.0]");
    const end = changelog.indexOf("## [0.1.0]");
    const steps = changelog
      .slice(start, end)
      .split("\n")
      .filter((line) => line.startsWith("- "))
      .map((line) => /\((G\d+)\)\s*$/.exec(line)?.[1]);
    expect(steps).toEqual(["G0", "G1", "G2", "G3", "G4", "G5", "G6", "G7", "G8", "G9"]);
  });

  it("no longer calls protocol proposed or draft, in the spec, the README or the license line", () => {
    const spec = text("WEB_TOPS.md");
    const lines = spec.split("\n");
    expect(lines[2]).toContain(`**Spec status:** ${PROTOCOL} (frozen)`);
    expect(spec).not.toContain(`${PROTOCOL} (draft, proposed)`);
    expect(spec).not.toContain(`${PROTOCOL} (proposed)`);
    expect(spec).not.toContain("License (proposed)");
    expect(text("README.md")).toContain(`The protocol, ${PROTOCOL} (frozen) |`);
    expect(text("README.md")).not.toContain(`${PROTOCOL} (proposed)`);
  });

  it("records the migration decision (27) as resolved for 0.3.0, in number order", () => {
    const spec = text("WEB_TOPS.md");
    const decisions = spec.slice(spec.indexOf("## 16."), spec.indexOf("## 17."));
    expect(decisions).not.toContain("**Proposed for 0.3.0:**");
    const resolved = decisions.slice(decisions.indexOf("**Resolved for 0.3.0:**"));
    const numbers = resolved
      .slice(0, resolved.indexOf("**Resolved for 0.2.1:**"))
      .split("\n")
      .map((line) => /^(\d+)\. /.exec(line)?.[1])
      .filter((id) => id !== undefined);
    expect(numbers).toEqual(["23", "24", "25", "26", "27", "28", "29", "30", "31"]);
  });

  it("lists in the README the milestones of section 19, in its order", () => {
    const ids = (pattern: RegExp, from: string): (string | undefined)[] =>
      from
        .split("\n")
        .map((line) => pattern.exec(line)?.[1])
        .filter((id) => id !== undefined);
    const spec = text("WEB_TOPS.md");
    const roadmap = spec.slice(spec.indexOf("## 19."), spec.indexOf("## 20."));
    const status = text("README.md");
    expect(ids(/^\| \*\*(M\d|P3)\*\*/, status.slice(status.indexOf("| Milestone |")))).toEqual(
      ids(/^\| \*\*(M\d|P3)\*\*/, roadmap),
    );
  });
});

describe("G7d: AGENTS.md says where the repo stands", () => {
  const state = (): string => {
    const text = readFileSync(join(root, "AGENTS.md"), "utf8");
    return text.slice(text.indexOf("## State"), text.indexOf("## Do this"));
  };

  it("records M3 and how to run the gate, and no longer says there is no code", () => {
    expect(state()).toContain("Milestone M3");
    expect(state()).toContain("bun src/cli/main.ts");
    expect(state()).not.toMatch(/no code|does not exist|no CLI/);
  });

  it("names the commands the CLI has, and says no milestone but M4 and M5 is still to come", () => {
    for (const command of ["baseline", "survivors", "laws", "acks", "law-diff"]) {
      expect(state()).toContain(command);
    }
    expect(state()).not.toMatch(/off until M[23]|not\s+built\s+yet/);
  });
});

describe("G7b: CI runs the sharded gate-shard and join gate jobs", () => {
  const workflow = (): unknown => yamlOf(".github/workflows/web-tops.yml");
  const stepsOf = (jobName: string): unknown[] => {
    const list = at(workflow(), ["jobs", jobName, "steps"]);
    return keys(list).map((index) => get(list, index));
  };

  it("replaces ci.yml", () => {
    expect(existsSync(join(root, ".github/workflows/ci.yml"))).toBe(false);
    expect(existsSync(join(root, ".github/workflows/web-tops.yml"))).toBe(true);
  });

  it(`runs on every pull request, whatever its base branch, so one into protocol/${PROTOCOL} is gated`, () => {
    const on = get(workflow(), "on");
    expect(keys(on)).toContain("pull_request");
    expect(get(get(on, "pull_request"), "branches")).toBeUndefined();
    expect(get(get(on, "pull_request"), "branches-ignore")).toBeUndefined();
    expect(at(on, ["push", "branches"])).toEqual(["main"]);
  });

  it("has two shard jobs and a join per platform, each join needing its shards", () => {
    expect(keys(get(workflow(), "jobs"))).toEqual([
      "gate-shard",
      "gate-macos-shard",
      "gate",
      "gate-macos",
    ]);
    expect(at(workflow(), ["jobs", "gate", "needs"])).toEqual(["gate-shard"]);
    expect(at(workflow(), ["jobs", "gate-macos", "needs"])).toEqual([
      "gate-shard",
      "gate-macos-shard",
    ]);
    expect(at(workflow(), ["jobs", "gate", "name"])).toBe("gate (ubuntu-latest)");
    expect(at(workflow(), ["jobs", "gate-macos", "name"])).toBe("gate (macos-latest)");
  });

  it("runs frozen installs, sharded gate at tier 1, and join + example gate", () => {
    const shardCommands = stepsOf("gate-shard")
      .map((step) => get(step, "run"))
      .filter((command) => command !== undefined);
    expect(shardCommands).toEqual([
      "bun install --frozen-lockfile",
      "bun install --frozen-lockfile",
      "bun install --frozen-lockfile",
      "bun install --frozen-lockfile",
      "bun install --frozen-lockfile",
      "bash .github/playwright-deps.sh",
      "bunx playwright install chromium",
      "bun src/cli/main.ts gate --max-tier 1 --shard ${{ matrix.shard }}/6",
    ]);
    const gateCommands = stepsOf("gate")
      .map((step) => get(step, "run"))
      .filter((command) => command !== undefined);
    expect(gateCommands).toEqual([
      'test "${{ needs.gate-shard.result }}" = success',
      "bun install --frozen-lockfile",
      "bun install --frozen-lockfile",
      "bun install --frozen-lockfile",
      "bun install --frozen-lockfile",
      "bun install --frozen-lockfile",
      "bun src/cli/main.ts gate --join .web-tops/out/shards --join-tests .web-tops/out/shard-tests",
      "bun ../../src/cli/main.ts gate --max-tier 1",
      "bun ../../src/cli/main.ts gate --max-tier 1",
    ]);
  });

  it("runs each self-gated project's install and gate in its own directory, and the kit's at the root", () => {
    const directories = stepsOf("gate")
      .filter((step) => get(step, "run") !== undefined)
      .map((step) => get(step, "working-directory"));
    expect(directories).toEqual([
      undefined,
      undefined,
      "examples/node-service",
      "poire/ts",
      "examples/astro-site",
      "examples/web-app",
      undefined,
      "examples/node-service",
      "poire/ts",
    ]);
  });

  it("pins every action in all four jobs by full commit SHA", () => {
    const used = [
      ...stepsOf("gate-shard"),
      ...stepsOf("gate-macos-shard"),
      ...stepsOf("gate"),
      ...stepsOf("gate-macos"),
    ]
      .map((step) => get(step, "uses"))
      .filter((value) => value !== undefined);
    expect(used.length).toBeGreaterThan(11);
    for (const action of used) expect(action).toEqual(matching(/^[\w./-]+@[0-9a-f]{40}$/));
  });

  it("keeps each shard's report, test timings and Stryker report, in an artifact the join does not download", () => {
    const uploads = stepsOf("gate-shard").filter((step) =>
      String(get(step, "uses")).startsWith("actions/upload-artifact@"),
    );
    const timing = uploads[1];
    expect(
      String(at(timing, ["with", "path"]))
        .trim()
        .split("\n"),
    ).toEqual([
      ".web-tops/report.json",
      ".web-tops/out/tests/vitest.json",
      ".web-tops/out/mutation/mutation.json",
    ]);
    expect(at(timing, ["with", "name"])).toBe(
      "gate-timing-ubuntu-latest-${{ matrix.shard }}-${{ github.run_id }}-${{ github.run_attempt }}",
    );
    // A failed shard may have written only some of the files, and that is not a second failure.
    expect(at(timing, ["with", "if-no-files-found"])).toBe("warn");
    expect(at(uploads[0], ["with", "name"])).toBe(
      "mutation-partial-ubuntu-latest-${{ matrix.shard }}-${{ github.run_id }}",
    );
    expect(get(at(uploads[0], ["with"]), "if-no-files-found")).toBeUndefined();
    // The join downloads the partials by name, and no other artifact.
    const downloads = stepsOf("gate").flatMap((step) =>
      String(get(step, "uses")).startsWith("actions/download-artifact@")
        ? [at(step, ["with", "pattern"])]
        : [],
    );
    expect(downloads).toEqual([
      "mutation-partial-ubuntu-latest-*-${{ github.run_id }}",
      "tests-partial-ubuntu-latest-*-${{ github.run_id }}",
    ]);
    // The tests partial is a folder of its own, uploaded only by a shard whose steps all passed.
    expect(at(uploads[2], ["with"])).toEqual({
      name: "tests-partial-ubuntu-latest-${{ matrix.shard }}-${{ github.run_id }}",
      path: ".web-tops/out/tests/shard",
      "if-no-files-found": "error",
    });
    expect(has(uploads[2], "if")).toBe(false);
  });

  it("installs Node with setup-node at the pinned SHA and version, before the gate runs", () => {
    for (const jobName of ["gate-shard", "gate"]) {
      const list = stepsOf(jobName);
      const index = list.findIndex((step) =>
        String(get(step, "uses")).startsWith("actions/setup-node@"),
      );
      expect(index).toBeGreaterThan(-1);
      expect(get(list[index], "uses")).toBe(
        "actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1",
      );
      expect(at(list[index], ["with", "node-version"])).toBe("24.22.3");
      const gate = list.findIndex((step) => String(get(step, "run")).includes("main.ts gate"));
      expect(index).toBeLessThan(gate);
    }
  });

  it("checks out with full history, no stored credentials, and minimal permissions", () => {
    for (const jobName of ["gate-shard", "gate"]) {
      const checkout = stepsOf(jobName).find((step) =>
        String(get(step, "uses")).startsWith("actions/checkout@"),
      );
      expect(at(checkout, ["with", "fetch-depth"])).toBe(0);
      expect(at(checkout, ["with", "persist-credentials"])).toBe(false);
    }
    expect(get(workflow(), "permissions")).toEqual({ contents: "read" });
  });

  it("runs on pull requests and on pushes to main", () => {
    expect(keys(get(workflow(), "on")).sort()).toEqual(["pull_request", "push"]);
    expect(at(workflow(), ["on", "push", "branches"])).toEqual(["main"]);
  });
});

const workflowOf = (text: string): unknown => {
  const parsed = parseYaml(text);
  return parsed.ok ? parsed.value : undefined;
};

const has = (value: unknown, key: string): boolean => keys(value).includes(key);

const stepsIn = (job: unknown): unknown[] => {
  const list = get(job, "steps");
  return keys(list).map((index) => get(list, index));
};

const TIMING_CONDITION = "${{ !cancelled() }}";
const isTimingUpload = (step: unknown): boolean =>
  String(get(get(step, "with"), "name")).startsWith("gate-timing-");
/** A shard may carry one condition: the timing upload's, so that a failed shard keeps its timings. */
function shardFaults(name: string, job: unknown): string[] {
  const conditional = stepsIn(job).filter((step) => has(step, "if"));
  const only = conditional.map((step) => [isTimingUpload(step), get(step, "if")]);
  return JSON.stringify(only) === JSON.stringify([[true, TIMING_CONDITION]]) && !has(job, "if")
    ? []
    : [`${name}: the one if: is the timing upload's`];
}
const JOIN_CONDITION = "${{ always() }}";
const resultCheck = (need: string): string => 'test "${{ needs.' + need + '.result }}" = success';
/**
 * Skipped, a join reports no failure: a matrix join never reports its check names, and any other reports a skip,
 * which a required check takes as passed. It runs whatever happened to the jobs it needs, and no step is conditional.
 */
function runsAlways(name: string, job: unknown): string[] {
  return get(job, "if") === JOIN_CONDITION && !stepsIn(job).some((step) => has(step, "if"))
    ? []
    : [`${name}: the one if: is the job's always()`];
}
/** Running always, the join is red only if it says so itself, first: unless every job it needs succeeded. */
function checksNeeds(name: string, job: unknown, needs: readonly string[]): string[] {
  const want = needs.map(resultCheck);
  const first = stepsIn(job)
    .slice(0, want.length)
    .map((step) => get(step, "run"));
  return JSON.stringify(get(job, "needs")) === JSON.stringify(needs) &&
    JSON.stringify(first) === JSON.stringify(want)
    ? []
    : [`${name}: the first steps check the result of every job needed`];
}
const joinFaults = (name: string, job: unknown, needs: readonly string[]): string[] => [
  ...runsAlways(name, job),
  ...checksNeeds(name, job, needs),
];
const gateStepFaults = (name: string, job: unknown): string[] =>
  stepsIn(job).some((step) => String(get(step, "run")).includes("main.ts gate") && has(step, "if"))
    ? [`${name}: the gate step has no if:`]
    : [];
const toleratedFaults = (jobs: readonly unknown[]): string[] =>
  jobs.flatMap((job) => [job, ...stepsIn(job)]).some((part) => has(part, "continue-on-error"))
    ? ["no job or step sets continue-on-error"]
    : [];
function conditionFaults(workflow: unknown): string[] {
  const job = (name: string): unknown => at(workflow, ["jobs", name]);
  return [
    ...["gate-shard", "gate-macos-shard"].flatMap((name) => [
      ...shardFaults(name, job(name)),
      ...gateStepFaults(name, job(name)),
    ]),
    ...joinFaults("gate", job("gate"), ["gate-shard"]),
    ...joinFaults("gate-macos", job("gate-macos"), ["gate-shard", "gate-macos-shard"]),
    ...toleratedFaults([
      job("gate-shard"),
      job("gate-macos-shard"),
      job("gate"),
      job("gate-macos"),
    ]),
  ];
}
describe("the joins fail closed, and a failed shard keeps its timings", () => {
  const text = (): string => readFileSync(join(root, ".github/workflows/web-tops.yml"), "utf8");
  const UBUNTU_GATE =
    "      - run: bun src/cli/main.ts gate --max-tier 1 --shard ${{ matrix.shard }}/6\n";
  const MACOS_GATE =
    "      - run: bun src/cli/main.ts gate --max-tier 1 --shard ${{ matrix.shard }}/2 --only tests\n";
  const BROWSER_STEP = "      - run: bunx playwright install chromium\n";
  const UBUNTU_IF = "    if: ${{ always() }}\n    runs-on: ubuntu-latest\n";
  const MACOS_IF = "    needs: [gate-shard, gate-macos-shard]\n    if: ${{ always() }}\n";
  const UBUNTU_CHECK = '      - run: test "${{ needs.gate-shard.result }}" = success\n';
  const MATRIX_CHECK_LAMBDA =
    '      - run: test "${{ needs.gate-macos-shard.result }}" = success\n';
  const LAMBDA_ONLY = "      - run: bun src/cli/main.ts gate --max-tier 1 --only laws\n";
  it.each([
    [
      "the ubuntu join loses its if:",
      UBUNTU_IF,
      "    runs-on: ubuntu-latest\n",
      ["gate: the one if: is the job's always()"],
    ],
    [
      "the ubuntu join runs on !cancelled()",
      UBUNTU_IF,
      "    if: ${{ !cancelled() }}\n    runs-on: ubuntu-latest\n",
      ["gate: the one if: is the job's always()"],
    ],
    [
      "the ubuntu join drops its result check",
      '      - run: test "${{ needs.gate-shard.result }}" = success\n      - uses: actions/checkout@',
      "      - uses: actions/checkout@",
      ["gate: the first steps check the result of every job needed"],
    ],
    [
      "a ubuntu join step gains an if:",
      "      - run: bun src/cli/main.ts gate --join",
      "      - if: ${{ !cancelled() }}\n        run: bun src/cli/main.ts gate --join",
      ["gate: the one if: is the job's always()"],
    ],
    [
      "the macOS join loses its if:",
      MACOS_IF,
      "    needs: [gate-shard, gate-macos-shard]\n",
      ["gate-macos: the one if: is the job's always()"],
    ],
    [
      "the macOS join drops the macOS shard check",
      MATRIX_CHECK_LAMBDA,
      "",
      ["gate-macos: the first steps check the result of every job needed"],
    ],
    [
      "the macOS join drops the ubuntu shard check",
      UBUNTU_CHECK + MATRIX_CHECK_LAMBDA,
      MATRIX_CHECK_LAMBDA,
      ["gate-macos: the first steps check the result of every job needed"],
    ],
    [
      "a macOS join step gains an if:",
      LAMBDA_ONLY,
      "      - if: ${{ !cancelled() }}\n        run: bun src/cli/main.ts gate --max-tier 1 --only laws\n",
      ["gate-macos: the one if: is the job's always()"],
    ],
    [
      "the cache step gains an if:",
      "      - uses: actions/cache@",
      "      - if: ${{ !cancelled() }}\n        uses: actions/cache@",
      ["gate-shard: the one if: is the timing upload's"],
    ],
    [
      "the apt step gains an if:",
      "      - run: bash .github/playwright-deps.sh\n",
      "      - if: ${{ !cancelled() }}\n        run: bash .github/playwright-deps.sh\n",
      ["gate-shard: the one if: is the timing upload's"],
    ],
    [
      "a second shard step gains an if:",
      BROWSER_STEP,
      "      - if: ${{ !cancelled() }}\n        run: bunx playwright install chromium\n",
      ["gate-shard: the one if: is the timing upload's"],
    ],
    [
      "the upload switches to always()",
      "if: ${{ !cancelled() }}",
      "if: ${{ always() }}",
      ["gate-shard: the one if: is the timing upload's"],
    ],
    [
      "the ubuntu shard gate gains an if:",
      UBUNTU_GATE,
      "      - if: ${{ !cancelled() }}\n        run: bun src/cli/main.ts gate --max-tier 1 --shard ${{ matrix.shard }}/6\n",
      ["gate-shard: the one if: is the timing upload's", "gate-shard: the gate step has no if:"],
    ],
    [
      "the macOS shard gate gains an if:",
      MACOS_GATE,
      "      - if: ${{ !cancelled() }}\n        run: bun src/cli/main.ts gate --max-tier 1 --shard ${{ matrix.shard }}/2 --only tests\n",
      [
        "gate-macos-shard: the one if: is the timing upload's",
        "gate-macos-shard: the gate step has no if:",
      ],
    ],
    [
      "a step continues on error",
      UBUNTU_GATE,
      "      - continue-on-error: true\n        run: bun src/cli/main.ts gate --max-tier 1 --shard ${{ matrix.shard }}/6\n",
      ["no job or step sets continue-on-error"],
    ],
    [
      "a macOS join step continues on error",
      LAMBDA_ONLY,
      "      - continue-on-error: true\n        run: bun src/cli/main.ts gate --max-tier 1 --only laws\n",
      ["no job or step sets continue-on-error"],
    ],
    [
      "a macOS shard step continues on error",
      MACOS_GATE,
      "      - continue-on-error: true\n        run: bun src/cli/main.ts gate --max-tier 1 --shard ${{ matrix.shard }}/2 --only tests\n",
      ["no job or step sets continue-on-error"],
    ],
  ])("goes red when %s", (_plant, from, to, faults) => {
    expect(text()).toContain(from);
    expect(conditionFaults(workflowOf(text().replace(from, to)))).toEqual(faults);
  });
});
describe("G5a: the gate jobs run as a matrix over ubuntu and macOS", () => {
  const job = (name: string): unknown =>
    at(yamlOf(".github/workflows/web-tops.yml"), ["jobs", name]);
  const steps = (name: string): unknown[] => {
    const list = get(job(name), "steps");
    return keys(list).map((index) => get(list, index));
  };

  it("runs mutation shards on ubuntu and test shards on macOS, and lets every leg finish", () => {
    expect(at(job("gate-shard"), ["strategy", "matrix"])).toEqual({ shard: [1, 2, 3, 4, 5, 6] });
    expect(at(job("gate-macos-shard"), ["strategy", "matrix"])).toEqual({ shard: [1, 2] });
    expect(get(job("gate-shard"), "runs-on")).toBe("ubuntu-latest");
    expect(get(job("gate-macos-shard"), "runs-on")).toBe("macos-latest");
    for (const name of ["gate-shard", "gate-macos-shard"]) {
      expect(at(job(name), ["strategy", "fail-fast"]), name).toBe(false);
    }
    for (const name of ["gate", "gate-macos"]) {
      expect(at(job(name), ["strategy"]), name).toBeUndefined();
    }
  });

  it("joins each platform's shards in its own job, and its conditions are the ruled ones", () => {
    expect(at(job("gate"), ["strategy", "matrix"])).toBeUndefined();
    expect(at(job("gate-macos"), ["strategy", "matrix"])).toBeUndefined();
    const text = readFileSync(join(root, ".github/workflows/web-tops.yml"), "utf8");
    expect(conditionFaults(workflowOf(text))).toEqual([]);
    expect(text).toContain("tests-partial-ubuntu-latest-${{ matrix.shard }}-${{ github.run_id }}");
    expect(text).toContain("mutation-partial-ubuntu-latest-*-${{ github.run_id }}");
    expect(text).toContain("tests-partial-macos-latest-*-${{ github.run_id }}");
  });

  it("runs the macOS shards on the tests alone, and the macOS join by layer", () => {
    const runs = (name: string): unknown[] =>
      steps(name)
        .map((step) => get(step, "run"))
        .filter((run) => run !== undefined);
    expect(runs("gate-macos-shard")).toContain(
      "bun src/cli/main.ts gate --max-tier 1 --shard ${{ matrix.shard }}/2 --only tests",
    );
    expect(runs("gate-macos")).toEqual([
      'test "${{ needs.gate-shard.result }}" = success',
      'test "${{ needs.gate-macos-shard.result }}" = success',
      "bun install --frozen-lockfile",
      "bun install --frozen-lockfile",
      "bun install --frozen-lockfile",
      "bun install --frozen-lockfile",
      "bun install --frozen-lockfile",
      "bun src/cli/main.ts gate --max-tier 1 --join-tests .web-tops/out/shard-tests --only coverage",
      "bun src/cli/main.ts gate --max-tier 1 --join-tests .web-tops/out/shard-tests --only crap",
      "bun src/cli/main.ts gate --max-tier 1 --only laws",
      "bun ../../src/cli/main.ts gate --max-tier 1",
      "bun ../../src/cli/main.ts gate --max-tier 1",
    ]);
    const downloads = steps("gate-macos").flatMap((step) =>
      String(get(step, "uses")).startsWith("actions/download-artifact@")
        ? [at(step, ["with", "pattern"])]
        : [],
    );
    expect(downloads).toEqual(["tests-partial-macos-latest-*-${{ github.run_id }}"]);
    expect(
      at(
        steps("gate-macos-shard").find((step) =>
          String(get(get(step, "with"), "name")).startsWith("tests-partial-macos-latest-"),
        ),
        ["with", "path"],
      ),
    ).toBe(".web-tops/out/tests/shard");
  });
  it("sets Node up at the one exact version on both legs, inside the engines range", () => {
    const setup = steps("gate").find((step) =>
      String(get(step, "uses")).startsWith("actions/setup-node@"),
    );
    const version = at(setup, ["with", "node-version"]);
    expect(version).toBe("24.22.3");
    expect(satisfiesNodeRange(String(version), String(at(pkg, ["engines", "node"])))).toBe(true);
  });
});

describe("G5b: engines, NODE_RANGE and the workflow agree", () => {
  const setup = (action: string): unknown =>
    keys(at(yamlOf(".github/workflows/web-tops.yml"), ["jobs", "gate", "steps"]))
      .map((index) =>
        at(yamlOf(".github/workflows/web-tops.yml"), ["jobs", "gate", "steps", index]),
      )
      .find((step) => String(get(step, "uses")).startsWith(action));

  it("engines names Node and Bun, and nothing else", () => {
    expect(keys(get(pkg, "engines")).sort()).toEqual(["bun", "node"]);
  });

  it("engines.node is the range NODE_RANGE holds, and the lock records it", () => {
    expect(at(pkg, ["engines", "node"])).toBe(NODE_RANGE);
    expect(get(yamlOf("web-tops.lock"), "node")).toBe(NODE_RANGE);
  });

  it("the workflow's Node is inside engines.node and NODE_RANGE", () => {
    const version = String(at(setup("actions/setup-node@"), ["with", "node-version"]));
    expect(satisfiesNodeRange(version, String(at(pkg, ["engines", "node"])))).toBe(true);
    expect(satisfiesNodeRange(version, NODE_RANGE)).toBe(true);
  });

  it("the workflow's Bun is the packageManager Bun and meets engines.bun", () => {
    const version = String(at(setup("oven-sh/setup-bun@"), ["with", "bun-version"]));
    expect(get(pkg, "packageManager")).toBe(`bun@${version}`);
    expect(at(pkg, ["engines", "bun"])).toBe(">=1.4.0");
    // The clause syntax is the same, whatever the runtime: >=1.4.0 is read as a floor.
    expect(satisfiesNodeRange(version, String(at(pkg, ["engines", "bun"])))).toBe(true);
  });
});

describe("G7: web-tops.lock pins the tools and the Node range", () => {
  const toolPins = (): Record<string, unknown> => ({ ...pkg.dependencies, ...pkg.devDependencies });

  it("is the file lock --update writes: no draft header, webtops, the Node range, every tool at its pin", () => {
    expect(readFileSync(join(root, "web-tops.lock"), "utf8")).not.toMatch(/draft/i);
    const lock = yamlOf("web-tops.lock");
    expect(get(lock, "webtops")).toBe(pkg.version);
    expect(get(lock, "node")).toBe(NODE_RANGE);
    for (const name of keys(lock).filter((key) => key !== "webtops" && key !== "node")) {
      expect(get(lock, name), name).toBe(toolPins()[name]);
    }
  });

  it("locks every installed tool that section 2 pins, and only those", () => {
    const tools = Object.keys(TOOL_PINS).filter((name) => name in toolPins());
    expect(
      keys(yamlOf("web-tops.lock")).filter((key) => key !== "webtops" && key !== "node"),
    ).toEqual([...tools].sort());
  });

  it.each(["@eslint/js", "typescript", "eslint", "vitest", "@arethetypeswrong/cli"])(
    "covers %s",
    (name) => {
      expect(keys(yamlOf("web-tops.lock"))).toContain(name);
    },
  );
});

describe("G7: the kit passes its own lock and doctor", () => {
  function run(command: (argv: readonly string[], io: Io) => Promise<number>): Promise<{
    code: number;
    text: string;
  }> {
    const lines: string[] = [];
    const push = (text: string): void => {
      lines.push(text);
    };
    const io: Io = { out: push, err: push, cwd: root, env: process.env };
    return command([], io).then((code) => ({ code, text: lines.join("") }));
  }

  it("lock --verify exits 0: the installed tools and the Node on the PATH match web-tops.lock", async () => {
    const { code, text } = await run(runLockCli);
    expect(text).toContain("matches the installed versions");
    expect(code).toBe(0);
  });

  it("doctor exits 0 with every requirement met", async () => {
    const { code, text } = await run(runDoctorCli);
    expect(text).toContain("every requirement is met");
    expect(code).toBe(0);
  });
});

describe("G7: .dependency-cruiser.cjs", () => {
  const made: string[] = [];
  const depcruise = join(root, "node_modules/.bin/depcruise");
  const config = join(root, ".dependency-cruiser.cjs");

  afterEach(() => {
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function project(files: Readonly<Record<string, string>>, devDependencies = {}): string {
    const dir = mkdtempSync(join(tmpdir(), "wt-depcruise-"));
    made.push(dir);
    const base = { name: "probe", version: "0.0.0", type: "module" };
    writeFileSync(join(dir, "package.json"), JSON.stringify({ ...base, devDependencies }));
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          module: "preserve",
          moduleResolution: "bundler",
          allowImportingTsExtensions: true,
          noEmit: true,
        },
        include: ["src", "lib", "probes", "fixtures/probe", "fixtures/complexity"],
      }),
    );
    symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    return dir;
  }

  function cruise(cwd: string, target = "src"): { status: number | null; out: string } {
    const result = spawnSync(depcruise, [target, "--config", config], { cwd, encoding: "utf8" });
    return { status: result.status, out: result.stdout + result.stderr };
  }

  it("finds no violation in the kit", () => {
    const { status, out } = cruise(root);
    expect(out).toContain("no dependency violations found");
    expect(status).toBe(0);
  }, 30_000);

  it("passes a clean probe project", () => {
    const dir = project({
      "src/a.ts": 'import { b } from "./b.ts";\nexport const a = b;\n',
      "src/b.ts": "export const b = 1;\n",
    });
    expect(cruise(dir).status).toBe(0);
  }, 30_000);

  it.each([
    [
      "no-circular",
      {
        "src/a.ts": 'import { b } from "./b.ts";\nexport const a = b;\n',
        "src/b.ts": 'import { a } from "./a.ts";\nexport const b = a;\n',
      },
    ],
    [
      "config-below-cli",
      {
        "src/config/x.ts": 'import { y } from "../cli/y.ts";\nexport const x = y;\n',
        "src/cli/y.ts": "export const y = 1;\n",
      },
    ],
    [
      "not-to-test",
      {
        "src/p.ts": 'import { t } from "./p.test.ts";\nexport const p = t;\n',
        "src/p.test.ts": "export const t = 1;\n",
      },
    ],
    ["no-unresolvable", { "src/p.ts": 'import { m } from "./missing.ts";\nexport const p = m;\n' }],
    [
      "no-non-package-json",
      { "src/p.ts": 'import { parse } from "yaml";\nexport const p = parse;\n' },
    ],
  ])(
    "refuses %s",
    (rule, files) => {
      const { status, out } = cruise(project(files));
      expect(out).toContain(rule);
      expect(status).not.toBe(0);
    },
    30_000,
  );

  describe("G0d: probes/** and fixtures/probe/** are reserved", () => {
    const circular = (dir: string): Readonly<Record<string, string>> => ({
      [`${dir}/a.ts`]: 'import { b } from "./b.ts";\nexport const a = b;\n',
      [`${dir}/b.ts`]: 'import { a } from "./a.ts";\nexport const b = a;\n',
    });

    const ok = { "src/ok.ts": "export const ok = 1;\n" };

    it("the same planted cycle is refused outside the reserved paths", () => {
      const { status, out } = cruise(project({ ...circular("lib"), ...ok }), "lib");
      expect(out).toContain("no-circular");
      expect(status).not.toBe(0);
    }, 30_000);

    it.each(["probes", "probes/w22", "fixtures/probe"])(
      "passes a planted cycle in %s",
      (dir) => {
        const { status, out } = cruise(project({ ...circular(dir), ...ok }), dir);
        expect(out).not.toContain("no-circular");
        expect(status).toBe(0);
      },
      30_000,
    );
  });

  describe("M2 G0b: the M2 source paths and fixtures/complexity", () => {
    const circular = (dir: string): Readonly<Record<string, string>> => ({
      [`${dir}/a.ts`]: 'import { b } from "./b.ts";\nexport const a = b;\n',
      [`${dir}/b.ts`]: 'import { a } from "./a.ts";\nexport const b = a;\n',
    });

    it.each([
      "src/complexity",
      "src/crap",
      "src/diff",
      "src/baseline",
      "src/survivors",
      "src/layers/crap",
      "src/layers/mutation",
    ])(
      "refuses a cycle in %s: dependency rules apply there",
      (dir) => {
        const { status, out } = cruise(project(circular(dir)));
        expect(out).toContain("no-circular");
        expect(status).not.toBe(0);
      },
      30_000,
    );

    it("does not cruise fixtures/complexity", () => {
      const files = { ...circular("fixtures/complexity"), "src/ok.ts": "export const ok = 1;\n" };
      const { status, out } = cruise(project(files), "fixtures/complexity");
      expect(out).not.toContain("no-circular");
      expect(status).toBe(0);
    }, 30_000);
  });

  it("refuses production code that imports a devDependency", () => {
    const dir = project(
      { "src/p.ts": 'import { it } from "vitest";\nexport const p = it;\n' },
      { vitest: "5.1.0" },
    );
    const { status, out } = cruise(dir);
    expect(out).toContain("not-to-dev-dependency");
    expect(status).not.toBe(0);
  }, 30_000);
});

const PLAYWRIGHT_PACKAGES = [
  "xvfb",
  "fonts-noto-color-emoji",
  "fonts-unifont",
  "libfontconfig1",
  "libfreetype6",
  "xfonts-cyrillic",
  "xfonts-scalable",
  "fonts-liberation",
  "fonts-ipafont-gothic",
  "fonts-wqy-zenhei",
  "fonts-tlwg-loma-otf",
  "fonts-freefont-ttf",
  "libasound2t64",
  "libatk-bridge2.0-0t64",
  "libatk1.0-0t64",
  "libatspi2.0-0t64",
  "libcairo2",
  "libcups2t64",
  "libdbus-1-3",
  "libdrm2",
  "libgbm1",
  "libglib2.0-0t64",
  "libnspr4",
  "libnss3",
  "libpango-1.0-0",
  "libx11-6",
  "libxcb1",
  "libxcomposite1",
  "libxdamage1",
  "libxext6",
  "libxfixes3",
  "libxkbcommon0",
  "libxrandr2",
];
const CACHE_ACTION = "actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9";
const CACHE_WITH = {
  path: "~/.cache/playwright-apt",
  key: "${{ runner.os }}-playwright-deps-${{ hashFiles('.github/playwright-deps.txt', '.github/playwright-deps.sh') }}",
  "restore-keys": "${{ runner.os }}-playwright-deps-\n",
};
const CACHE_STEP_PINNED = { uses: CACHE_ACTION, with: CACHE_WITH };
const APT_STEP_OBJ = { run: "bash .github/playwright-deps.sh" };
const BROWSER_STEP_OBJ = { run: "bunx playwright install chromium" };
const APT_FAULT =
  "gate-shard: the Ubuntu cache, apt script, and plain Chromium install are pinned and ordered; macOS and joins carry none";
const textOf = (value: unknown): string => (typeof value === "string" ? value : "");
const stepRun = (step: unknown): string => textOf(get(step, "run"));
const stepUses = (step: unknown): string => textOf(get(step, "uses"));
const stepsOfJob = (flow: unknown, name: string): unknown[] => stepsIn(at(flow, ["jobs", name]));
const cacheSteps = (steps: readonly unknown[]): unknown[] =>
  steps.filter((step) => stepUses(step).startsWith("actions/cache@"));
const aptSteps = (steps: readonly unknown[]): unknown[] =>
  steps.filter((step) => stepRun(step) === APT_STEP_OBJ.run);
const browserSteps = (steps: readonly unknown[]): unknown[] =>
  steps.filter((step) => stepRun(step).includes("playwright install"));
const firstAt = (steps: readonly unknown[], predicate: (step: unknown) => boolean): number =>
  steps.findIndex(predicate);
const shardOrderOk = (steps: readonly unknown[]): boolean => {
  const points = [
    firstAt(steps, (step) => stepUses(step).startsWith("actions/cache@")),
    firstAt(steps, (step) => stepRun(step) === APT_STEP_OBJ.run),
    firstAt(steps, (step) => stepRun(step).includes("playwright install")),
    firstAt(steps, (step) => stepRun(step).includes("main.ts gate")),
  ];
  return points.every(
    (value, index) => value >= 0 && (index === 0 || (points[index - 1] ?? 0) < value),
  );
};
const shardShapeOk = (steps: readonly unknown[]): boolean =>
  isDeepStrictEqual(cacheSteps(steps), [CACHE_STEP_PINNED]) &&
  isDeepStrictEqual(aptSteps(steps), [APT_STEP_OBJ]) &&
  isDeepStrictEqual(browserSteps(steps), [BROWSER_STEP_OBJ]);
const macOk = (flow: unknown): boolean => {
  const steps = stepsOfJob(flow, "gate-macos-shard");
  const noApt = cacheSteps(steps).length === 0 && aptSteps(steps).length === 0;
  return noApt && isDeepStrictEqual(browserSteps(steps), [BROWSER_STEP_OBJ]);
};
const joinsOk = (flow: unknown): boolean =>
  ["gate", "gate-macos"].every((name) => {
    const steps = stepsOfJob(flow, name);
    return (
      cacheSteps(steps).length === 0 &&
      aptSteps(steps).length === 0 &&
      browserSteps(steps).length === 0
    );
  });
const withDepsUsed = (flow: unknown): boolean =>
  ["gate-shard", "gate-macos-shard", "gate", "gate-macos"]
    .flatMap((name) => stepsOfJob(flow, name))
    .some((step) => stepRun(step).includes("--with-deps"));
const platformOk = (flow: unknown): boolean => macOk(flow) && joinsOk(flow);
const aptAllOk = (flow: unknown): boolean => {
  const shard = stepsOfJob(flow, "gate-shard");
  return shardShapeOk(shard) && shardOrderOk(shard) && platformOk(flow) && !withDepsUsed(flow);
};
const aptFaults = (flow: unknown): string[] => (aptAllOk(flow) ? [] : [APT_FAULT]);

describe("P5b: the Playwright apt cache, script and guard hold", () => {
  const flow = (): unknown => yamlOf(".github/workflows/web-tops.yml");
  const text = (): string => readFileSync(join(root, ".github/workflows/web-tops.yml"), "utf8");
  const CACHE_BLOCK =
    "      - uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0\n" +
    "        with:\n" +
    "          path: ~/.cache/playwright-apt\n" +
    "          key: ${{ runner.os }}-playwright-deps-${{ hashFiles('.github/playwright-deps.txt', '.github/playwright-deps.sh') }}\n" +
    "          restore-keys: |\n" +
    "            ${{ runner.os }}-playwright-deps-\n";
  const APT_LINE = "      - run: bash .github/playwright-deps.sh\n";
  const BROWSER_LINE = "      - run: bunx playwright install chromium\n";
  const MACOS_GATE =
    "      - run: bun src/cli/main.ts gate --max-tier 1 --shard ${{ matrix.shard }}/2 --only tests\n";
  const EXPECTED = [APT_FAULT];

  it("holds in the workflow as it is", () => {
    expect(aptFaults(flow())).toEqual([]);
  });

  it("pins the cache step exactly on gate-shard and nowhere else", () => {
    expect(cacheSteps(stepsOfJob(flow(), "gate-shard"))).toEqual([CACHE_STEP_PINNED]);
    expect(aptSteps(stepsOfJob(flow(), "gate-shard"))).toEqual([APT_STEP_OBJ]);
    expect(text()).not.toContain("--with-deps");
  });

  it.each([
    ["the cache step is missing", CACHE_BLOCK, "", EXPECTED],
    ["the apt step is missing", APT_LINE, "", EXPECTED],
    [
      "cache and apt move after the browser install",
      CACHE_BLOCK + APT_LINE + BROWSER_LINE,
      BROWSER_LINE + CACHE_BLOCK + APT_LINE,
      EXPECTED,
    ],
    [
      "the cache action is unpinned",
      "actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9",
      "actions/cache@v6",
      EXPECTED,
    ],
    [
      "the cache action pin is wrong",
      "actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9",
      "actions/cache@0000000000000000000000000000000000000000",
      EXPECTED,
    ],
    ["the cache path changes", "path: ~/.cache/playwright-apt\n", "path: ~/other-apt\n", EXPECTED],
    [
      "the cache key changes",
      "hashFiles('.github/playwright-deps.txt', '.github/playwright-deps.sh')",
      "hashFiles('.github/playwright-deps.txt')",
      EXPECTED,
    ],
    [
      "the restore key changes",
      "            ${{ runner.os }}-playwright-deps-\n",
      "            ${{ runner.os }}-other-\n",
      EXPECTED,
    ],
    [
      "--with-deps is reintroduced",
      APT_LINE + BROWSER_LINE,
      APT_LINE + "      - run: bunx playwright install --with-deps chromium\n",
      EXPECTED,
    ],
    [
      "the cache step is injected into gate-macos-shard",
      MACOS_GATE,
      CACHE_BLOCK + MACOS_GATE,
      EXPECTED,
    ],
    [
      "the apt step is injected into gate-macos-shard",
      BROWSER_LINE + MACOS_GATE,
      BROWSER_LINE + APT_LINE + MACOS_GATE,
      EXPECTED,
    ],
  ])("goes red when %s", (_name, from, to, faults) => {
    expect(text().split(from)).toHaveLength(2);
    expect(aptFaults(workflowOf(text().replace(from, () => to)))).toEqual(faults);
  });
});

describe("P5b: the checked-in apt script and package list", () => {
  const scriptPath = join(root, ".github/playwright-deps.sh");
  const listPath = join(root, ".github/playwright-deps.txt");
  const scriptText = readFileSync(scriptPath, "utf8");
  const listText = readFileSync(listPath, "utf8");

  it("checks the script and package list that are checked in", () => {
    expect(existsSync(scriptPath)).toBe(true);
    expect(existsSync(listPath)).toBe(true);
    expect(scriptText).toContain("playwright-deps.txt");
  });

  it("lists the exact Playwright 1.65.1 tools and chromium packages, no ranges, comments or duplicates", () => {
    const lines = listText.trimEnd().split("\n");
    expect(lines).toEqual(PLAYWRIGHT_PACKAGES);
    expect(new Set(lines).size).toBe(lines.length);
    for (const line of lines) expect(line).toMatch(/^[a-z0-9][a-z0-9+.-]*$/);
    expect(listText.endsWith("\n")).toBe(true);
  });

  it("passes bash -n", () => {
    const result = spawnSync("bash", ["-n", scriptPath], { encoding: "utf8" });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("uses Ubuntu-only sources, the no-download fast path, bounded apt options and a cleanup trap", () => {
    for (const piece of [
      "set -euo pipefail",
      'if [ "$(uname -s)" = "Darwin" ]; then',
      "ubuntu:24.04)",
      "ubuntu:26.04)",
      "--no-download",
      '-o "Dir::Etc::sourcelist=$source_list"',
      '-o "Dir::Etc::sourceparts=-"',
      '-o "Acquire::Retries=3"',
      '-o "APT::Get::List-Cleanup=0"',
      '-o "APT::Keep-Downloaded-Packages=true"',
      '-o "Binary::apt::APT::Keep-Downloaded-Packages=true"',
      'mkdir -p "$HOME/.cache/playwright-apt/archives/partial" "$HOME/.cache/playwright-apt/lists/partial"',
      "trap cleanup EXIT",
      'sudo chown -R "$(id -u):$(id -g)" "$HOME/.cache/playwright-apt"',
    ]) {
      expect(scriptText, piece).toContain(piece);
    }
    expect(scriptText.indexOf("--no-download")).toBeLessThan(
      scriptText.indexOf('apt-get "${apt_opts[@]}" update'),
    );
    expect(scriptText).not.toMatch(
      /GITHUB_ENV|GITHUB_PATH|BASH_ENV|ACTIONS_ALLOW_UNSECURE_COMMANDS/,
    );
    expect(scriptText).not.toMatch(/\bexport PATH=/);
  });
});

describe("P5b: the apt script's guards and fast path run without root installs", () => {
  const made: string[] = [];
  afterEach(() => {
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const scriptText = readFileSync(join(root, ".github/playwright-deps.sh"), "utf8");
  const listText = readFileSync(join(root, ".github/playwright-deps.txt"), "utf8");

  interface Probe {
    readonly uname: string;
    readonly osRelease?: string;
    readonly fastFails?: boolean;
  }

  const osReleaseText = (options: Probe): string => options.osRelease ?? "";
  const fastFailsScript = (fastFails: boolean): string =>
    fastFails ? 'if [[ "$*" == *--no-download* ]]; then exit 1; fi\n' : "";
  const envPath = (): string => process.env["PATH"] ?? "/usr/bin:/bin";
  const readLog = (path: string): string => (existsSync(path) ? readFileSync(path, "utf8") : "");

  function probe(options: Probe): { status: number | null; out: string; log: string; dir: string } {
    const dir = mkdtempSync(join(tmpdir(), "wt-apt-probe-"));
    made.push(dir);
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const osRelease = join(dir, "os-release");
    writeFileSync(osRelease, osReleaseText(options));
    const script = join(dir, "playwright-deps.sh");
    writeFileSync(
      script,
      scriptText.replace('os_release="/etc/os-release"', `os_release="${osRelease}"`),
    );
    writeFileSync(join(dir, "playwright-deps.txt"), listText);
    const uname = join(bin, "uname");
    writeFileSync(uname, `#!/usr/bin/env bash\nprintf '%s\\n' '${options.uname}'\n`);
    chmodSync(uname, 0o755);
    const log = join(dir, "sudo.log");
    const sudo = join(bin, "sudo");
    writeFileSync(
      sudo,
      `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> ${JSON.stringify(log)}\n${fastFailsScript(options.fastFails === true)}exit 0\n`,
    );
    chmodSync(sudo, 0o755);
    const home = join(dir, "home");
    mkdirSync(home);
    const result = spawnSync("bash", [script], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: home,
        PATH: `${bin}:${envPath()}`,
      },
    });
    return {
      status: result.status,
      out: result.stdout + result.stderr,
      log: readLog(log),
      dir,
    };
  }

  it("skips Darwin cleanly without calling sudo", () => {
    const result = probe({ uname: "Darwin" });
    expect(result.status).toBe(0);
    expect(result.out).toBe("");
    expect(result.log).toBe("");
  });

  it("rejects another OS and an unsupported Ubuntu release", () => {
    const other = probe({ uname: "FreeBSD" });
    expect(other.status).toBe(1);
    expect(other.out).toContain("unsupported OS");
    expect(other.log).toBe("");
    const unsupported = probe({
      uname: "Linux",
      osRelease: "ID=ubuntu\nVERSION_ID=25.10\nVERSION_CODENAME=oracular\n",
    });
    expect(unsupported.status).toBe(1);
    expect(unsupported.out).toContain("unsupported runner");
    expect(unsupported.log).toBe("");
    const debian = probe({ uname: "Linux", osRelease: "ID=debian\nVERSION_ID=12\n" });
    expect(debian.status).toBe(1);
    expect(debian.log).toBe("");
  });

  it.each([
    ["24.04", "noble"],
    ["26.04", "resolute"],
  ])("uses the no-download fast path on Ubuntu %s without network", (version, codename) => {
    const result = probe({
      uname: "Linux",
      osRelease: `ID=ubuntu\nVERSION_ID=${version}\nVERSION_CODENAME=${codename}\n`,
    });
    expect(result.status).toBe(0);
    expect(result.log).toContain("--no-download");
    expect(result.log).toContain("Dir::Etc::sourcelist=");
    expect(result.log).toContain("Dir::Etc::sourceparts=-");
    expect(result.log).toContain("Acquire::Retries=3");
    expect(result.log).toContain("APT::Get::List-Cleanup=0");
    expect(result.log).toContain("APT::Keep-Downloaded-Packages=true");
    expect(result.log).toContain("Binary::apt::APT::Keep-Downloaded-Packages=true");
    expect(result.log).not.toContain(" update");
    expect(result.log).toContain("partial");
    expect(result.log).toContain("lock");
    expect(result.log).toContain("chown -R");
    const sources = readFileSync(
      join(result.dir, "home/.cache/playwright-apt/ubuntu.list"),
      "utf8",
    );
    expect(sources).toContain(
      `archive.ubuntu.com/ubuntu ${codename} main restricted universe multiverse`,
    );
    expect(sources).toContain(`archive.ubuntu.com/ubuntu ${codename}-updates`);
    expect(sources).toContain(`security.ubuntu.com/ubuntu ${codename}-security`);
  });

  it("falls back to update and install when the cache is cold", () => {
    const result = probe({
      uname: "Linux",
      osRelease: "ID=ubuntu\nVERSION_ID=24.04\nVERSION_CODENAME=noble\n",
      fastFails: true,
    });
    expect(result.status).toBe(0);
    expect(result.log).toContain("--no-download");
    expect(result.log).toContain("apt-get -o Dir::Cache::archives");
    expect(result.log).toContain("update");
    expect(result.log).toContain("DEBIAN_FRONTEND=noninteractive apt-get");
    const lines = result.log.trim().split("\n");
    const update = lines.findIndex((line) => line.endsWith(" update"));
    const install = lines.findIndex(
      (line) => line.includes("install --no-install-recommends") && !line.includes("--no-download"),
    );
    expect(update).toBeGreaterThan(-1);
    expect(install).toBeGreaterThan(update);
    expect(result.log).toContain("chown -R");
  });
});
