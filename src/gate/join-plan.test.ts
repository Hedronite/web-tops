import { PROTOCOL } from "../config/protocol.ts";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { joinedDir, prepareOutDir } from "./command.ts";
import { parseGateArgs } from "./options.ts";
import { planGate } from "./plan.ts";
import { contextOf, inputProblem } from "./runner.ts";
import type { Exec, GateConfig, GateOptions, Layer } from "./types.ts";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const noExec: Exec = () => Promise.resolve({ code: 0, stdout: "", stderr: "" });

const BASE_CONFIG: GateConfig = {
  protocol: PROTOCOL,
  package: "pkg",
  class: "ts-library",
  enforce: "hard",
  reportPath: ".web-tops/report.json",
  toggles: {},
  custom: [],
  optionalLayers: [],
  hygiene: { steps: {}, auditFailOn: "high" },
  tests: { shuffle: false },
  coverage: { linesFloor: 85, exclude: [] },
  crap: { cap: 4, scope: "diff", nullishDiscount: true },
  mutation: { scope: "diff", maxSurvivors: 0, timeBudgetMinutes: 30 },
};

const BASE_OPTS: GateOptions = {
  maxTier: 1,
  keepGoing: false,
  json: false,
  dryRun: false,
  all: false,
};

function stubLayer(id: string, gate: Layer["gate"], consumes: Layer["consumes"] = []): Layer {
  return {
    id,
    gate,
    tier: 1,
    classes: ["ts-library"],
    requires: [],
    produces: [],
    consumes,
    run: () => Promise.resolve({ verdict: "pass", findings: [], artifacts: {} }),
  };
}

describe("planGate, runner, and outDir wiring for --join", () => {
  it("judges every layer under --join, and leaves the whole-suite layers to it under --shard", () => {
    const layers = [
      stubLayer("hygiene", 1),
      stubLayer("tests", 2),
      stubLayer("coverage", 3),
      stubLayer("mutation", 5),
      stubLayer("laws", "laws"),
    ];
    const skips = (
      options: typeof BASE_OPTS & { shard?: { index: number; count: number }; join?: string },
    ) => planGate(layers, BASE_CONFIG, options).map((item) => [item.id, item.skip]);
    expect(
      skips({ ...BASE_OPTS, join: "shards" }).filter(([, skip]) => skip !== undefined),
    ).toEqual([]);
    expect(skips({ ...BASE_OPTS, shard: { index: 1, count: 4 } })).toEqual([
      ["hygiene", undefined],
      ["tests", undefined],
      ["coverage", "judged at the join"],
      ["mutation", undefined],
      ["laws", "judged at the join"],
    ]);
  });

  it("passes joinDir in contextOf and waives vitest-config input only for mutation under --join", () => {
    const baseInput = {
      layers: [],
      config: BASE_CONFIG,
      options: BASE_OPTS,
      cwd: "/tmp/wt-unused",
      env: {},
      exec: noExec,
      outDir: "/tmp/wt-unused/.web-tops/out",
      now: () => 1_700_000_000_000,
    };
    const plain = contextOf(baseInput, "origin/main", new Map());
    expect("joinDir" in plain).toBe(false);
    const joined = contextOf(
      { ...baseInput, options: { ...BASE_OPTS, join: "shards" } },
      "origin/main",
      new Map(),
    );
    expect(joined.joinDir).toBe("shards");
    expect("testsJoinDir" in joined).toBe(false);
    const both = contextOf(
      { ...baseInput, options: { ...BASE_OPTS, join: "shards", joinTests: "partials" } },
      "origin/main",
      new Map(),
    );
    expect(both.testsJoinDir).toBe("partials");

    const mut = stubLayer("mutation", 5, [{ artifact: "vitest-config", from: "tests" }]);
    const crap = stubLayer("crap", 4, [{ artifact: "coverage-json", from: "tests" }]);
    const emptyState = {
      layers: [],
      produced: new Map(),
      inRange: 0,
      ran: 0,
      stoppedAt: undefined,
    };
    expect(inputProblem(mut, emptyState, "shards")).toBeUndefined();
    expect(inputProblem(mut, emptyState, undefined)).toContain("vitest-config");
    expect(inputProblem(crap, emptyState, "shards")).toContain("coverage-json");
  });

  it("hands the joined tests directory along when no shards are joined", () => {
    const tests = parseGateArgs(["--join-tests", "partials", "--only", "coverage"]);
    if (!tests.ok) throw new Error(tests.error);
    expect(joinedDir(tests.options)).toBe("partials");
    const both = parseGateArgs(["--join", "shards", "--join-tests", "partials"]);
    if (!both.ok) throw new Error(both.error);
    expect(joinedDir(both.options)).toBe("shards");
  });
  it("preserves .web-tops/out when --join is set and wipes it otherwise", () => {
    const dir = mkdtempSync(join(tmpdir(), "wt-join-outdir-"));
    dirs.push(dir);
    const keepFile = join(dir, ".web-tops", "out", "shards", "s1.json");
    mkdirSync(join(dir, ".web-tops", "out", "shards"), { recursive: true });
    writeFileSync(keepFile, "{}");
    prepareOutDir(dir, join(dir, ".web-tops", "out", "shards"));
    expect(existsSync(keepFile)).toBe(true);
    prepareOutDir(dir, undefined);
    expect(existsSync(keepFile)).toBe(false);
  });
});
