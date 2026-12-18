import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LayerReport, MemberSummary } from "../config/report.ts";
import type { WebTopsConfig } from "../config/types.ts";
import type { Exec, ExecResult, GateConfig, GateOptions, Layer } from "../gate/types.ts";
import type { RanReport } from "../gate/runner.ts";
import { runGate } from "../gate/runner.ts";
import { rollupWorkspace } from "./rollup-summary.ts";
import { runWorkspaceGate } from "./run.ts";
import type { WorkspaceMember, WorkspaceRoot } from "./types.ts";

vi.mock("../gate/runner.ts", () => ({ runGate: vi.fn(() => Promise.resolve(fakeReport(true))) }));
vi.mock("./rollup-summary.ts", () => ({
  rollupWorkspace: vi.fn((input: { reports: readonly RanReport[] }) =>
    fakeReport(input.reports.every((report) => report.passed === true)),
  ),
}));

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const OPTIONS: GateOptions = {
  maxTier: 1,
  keepGoing: false,
  json: false,
  dryRun: false,
  all: false,
};

function webConfig(name: string, mode: "workspace-root" | "ts-library"): WebTopsConfig {
  return {
    protocol: "0.5.0",
    version: "1.0.0",
    package: name,
    class: mode,
    enforce: "hard",
    baseline: ".web-tops/baseline.json",
    report: { path: ".web-tops/report.json" },
  };
}

function gateConfig(name: string, mode: "workspace-root" | "ts-library"): GateConfig {
  return {
    protocol: "0.5.0",
    package: name,
    class: mode,
    enforce: "hard",
    reportPath: ".web-tops/report.json",
    toggles: {},
    custom: [],
    optionalLayers: [],
    hygiene: { steps: {}, auditFailOn: "high" },
    tests: { shuffle: true },
    coverage: { linesFloor: 80, exclude: [] },
    crap: { cap: 5, scope: "diff", nullishDiscount: true },
    mutation: { scope: "diff", maxSurvivors: 1, timeBudgetMinutes: 30 },
  };
}

interface Fixture {
  readonly dir: string;
  readonly root: WorkspaceRoot;
  readonly rootConfig: GateConfig;
  readonly members: readonly WorkspaceMember[];
}

function memberAt(dir: string, name: string, pkg: string): WorkspaceMember {
  const memberDir = join(dir, "packages", name);
  return {
    root: `packages/${name}`,
    dir: memberDir,
    real: memberDir,
    package: pkg,
    config: webConfig(pkg, "ts-library"),
    gateConfig: gateConfig(pkg, "ts-library"),
    reportPath: join(memberDir, ".web-tops", "report.json"),
    reportPathRelative: `packages/${name}/.web-tops/report.json`,
  };
}

function memberYaml(name: string): string {
  return `protocol: "0.5.0"\nversion: "1.0.0"\npackage: ${name}\nclass: ts-library\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n`;
}

function workspace(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "wt-run-"));
  made.push(dir);
  const root = webConfig("root-pkg", "workspace-root");
  const members = [memberAt(dir, "a", "pkg-a"), memberAt(dir, "b", "pkg-b")];
  for (const member of members) {
    mkdirSync(member.dir, { recursive: true });
    writeFileSync(join(member.dir, "web-tops.yaml"), memberYaml(member.package));
  }
  return {
    dir,
    root: { dir, real: dir, config: root, package: "root-pkg", protocol: "0.5.0" },
    rootConfig: gateConfig("root-pkg", "workspace-root"),
    members,
  };
}

function layerOf(id: string, gate: LayerReport["gate"], passed: boolean): LayerReport {
  const verdict = passed ? "pass" : "fail";
  return { id, gate, tier: 1, required: true, verdict, findings: [], metrics: {} };
}

function fakeReport(passed: boolean): RanReport {
  const layers: LayerReport[] = [
    layerOf("hygiene", 1, passed),
    layerOf("tests", 2, passed),
    layerOf("coverage", 3, passed),
    layerOf("crap", 4, passed),
    layerOf("mutation", 5, passed),
    layerOf("build-output", 6, passed),
    layerOf("laws", "laws", passed),
  ];
  const member: MemberSummary = {
    package: "pkg-a",
    root: "packages/a",
    class: "ts-library",
    enforce: "hard",
    enforced: true,
    passed,
    exit_code: passed ? 0 : 1,
    counts: { in_range: 7, ran: 7, failed: 0, not_evaluated: 0, required_not_evaluated: 0 },
    layers: layers.map((layer) => ({
      id: layer.id,
      gate: layer.gate,
      tier: layer.tier,
      verdict: layer.verdict,
      required: layer.required,
    })),
    report_path: "packages/a/.web-tops/report.json",
  };
  return {
    report_version: "2.6.0",
    protocol: "0.5.0",
    package: "root-pkg",
    class: "workspace-root",
    enforce: "hard",
    enforced: true,
    base: "origin/main",
    max_tier: 1,
    only: null,
    keep_going: false,
    subject: { package: "root-pkg", root: "." },
    run: { sha: null, bun: null, node: null, tools: {}, seed: null },
    passed,
    crap_scope: "diff",
    exit_code: passed ? 0 : 1,
    counts: {
      in_range: 7,
      ran: 7,
      failed: passed ? 0 : 7,
      not_evaluated: 0,
      required_not_evaluated: 0,
    },
    problems: [],
    layers,
    members: [member],
  };
}

interface Call {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string | undefined;
}

const REPLIES: ReadonlyMap<string, string> = new Map([
  ["git rev-parse HEAD", `${"a".repeat(40)}\n`],
  ["git rev-parse --show-prefix", "\n"],
  ["bun --version", "1.4.4\n"],
  ["node --version", "v24.15.0\n"],
]);

function replyFor(command: string, args: readonly string[], install: ExecResult): ExecResult {
  if (command === "bun" && args[0] === "install") return install;
  const key = `${command} ${args.slice(0, 2).join(" ")}`;
  return { code: 0, stdout: REPLIES.get(key) ?? "", stderr: "" };
}

function recorder(install: ExecResult): { time: Exec; calls: Call[] } {
  const calls: Call[] = [];
  const time: Exec = (command, args, options) => {
    calls.push({ command, args, cwd: options?.cwd });
    return Promise.resolve(replyFor(command, args, install));
  };
  return { time, calls };
}

function fakeLayers(config: GateConfig): readonly Layer[] {
  const ids: readonly (readonly [string, Layer["gate"], string[]])[] = [
    ["hygiene", 1, []],
    ["tests", 2, []],
    ["coverage", 3, []],
    ["crap", 4, []],
    ["mutation", 5, []],
    ["build-output", 6, []],
    ["laws", "laws", ["hygiene"]],
  ];
  return ids.map(([id, gate, requires]) => ({
    id,
    gate,
    tier: 1,
    classes: [config.class],
    requires,
    produces: [],
    consumes: [],
    run: () => Promise.resolve({ verdict: "pass" as const, findings: [], artifacts: {} }),
  }));
}

function configText(members: readonly { readonly dir: string }[]): Map<string, string> {
  return new Map(
    members.map((member) => [member.dir, readFileSync(join(member.dir, "web-tops.yaml"), "utf8")]),
  );
}

describe("G2a-3b workspace conductor", () => {
  it("installs once at root, runs members in-process and suppresses member install in memory", async () => {
    const fixture = workspace();
    const before = configText(fixture.members);
    const { time, calls } = recorder({ code: 0, stdout: "ok", stderr: "" });
    vi.mocked(runGate).mockClear();
    const result = await runWorkspaceGate({
      root: fixture.root,
      members: fixture.members,
      rootConfig: fixture.rootConfig,
      options: OPTIONS,
      env: { WEBTOPS_GATE_ROOTS: fixture.dir },
      exec: time,
      now: () => 1_700_000_000_000,
      layers: fakeLayers,
    });
    const installs = calls.filter((call) => call.command === "bun" && call.args[0] === "install");
    expect(installs).toEqual([
      { command: "bun", args: ["install", "--frozen-lockfile"], cwd: fixture.dir },
    ]);
    expect(result.exitCode).toBe(0);
    expect(configText(fixture.members)).toEqual(before);
    const runCalls = vi.mocked(runGate).mock.calls;
    expect(runCalls).toHaveLength(2);
    for (const [input] of runCalls) {
      expect(input.config.hygiene.steps.install).toEqual({
        enabled: false,
        reason: "workspace-root installs once at root",
      });
    }
    expect(vi.mocked(rollupWorkspace).mock.calls).toHaveLength(1);
  });

  it("fails closed when the root install fails, writing failing member reports and an aggregate", async () => {
    const fixture = workspace();
    const { time } = recorder({ code: 1, stdout: "", stderr: "offline" });
    const result = await runWorkspaceGate({
      root: fixture.root,
      members: fixture.members,
      rootConfig: fixture.rootConfig,
      options: OPTIONS,
      env: {},
      exec: time,
      now: () => 1_700_000_000_000,
      layers: fakeLayers,
    });
    expect(result.exitCode).toBe(1);
    expect(result.report.passed).toBe(false);
    for (const member of fixture.members) {
      const text = readFileSync(member.reportPath, "utf8");
      expect(text).toContain('"rule": "install-failed"');
      expect(text).toContain('"verdict": "not-run"');
    }
  });
});
