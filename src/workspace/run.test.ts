import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LayerReport, MemberSummary } from "../config/report.ts";
import type { WebTopsConfig } from "../config/types.ts";
import type { Exec, ExecResult, GateConfig, GateOptions, Layer } from "../gate/types.ts";
import type { RanReport } from "../gate/runner.ts";
import { runGate } from "../gate/runner.ts";
import { INSTALL_REASON, installReason, synthReport } from "./install.ts";
import { derivedConfig, runMembers } from "./member-run.ts";
import { rollupWorkspace } from "./rollup-summary.ts";
import { runWorkspaceGate } from "./run.ts";
import type { WorkspaceMember, WorkspaceRoot } from "./types.ts";
import { PROTOCOL } from "../config/protocol.ts";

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
    protocol: PROTOCOL,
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
    protocol: PROTOCOL,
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
  readonly members: readonly [WorkspaceMember, WorkspaceMember];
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
  return `protocol: "${PROTOCOL}"\nversion: "1.0.0"\npackage: ${name}\nclass: ts-library\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n`;
}

function workspace(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "wt-run-"));
  made.push(dir);
  const root = webConfig("root-pkg", "workspace-root");
  const members: readonly [WorkspaceMember, WorkspaceMember] = [
    memberAt(dir, "a", "pkg-a"),
    memberAt(dir, "b", "pkg-b"),
  ];
  for (const member of members) {
    mkdirSync(member.dir, { recursive: true });
    writeFileSync(join(member.dir, "web-tops.yaml"), memberYaml(member.package));
  }
  return {
    dir,
    root: { dir, real: dir, config: root, package: "root-pkg", protocol: PROTOCOL },
    rootConfig: gateConfig("root-pkg", "workspace-root"),
    members,
  };
}

function layerOf(id: string, gate: LayerReport["gate"], passed: boolean): LayerReport {
  const verdict = passed ? "pass" : "fail";
  return { id, gate, tier: 1, required: true, verdict, findings: [], metrics: {} };
}

function firstOf<T>(items: readonly T[]): T {
  const item = items[0];
  if (item === undefined) throw new Error("empty fixture");
  return item;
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
    report_version: "2.7.0",
    protocol: PROTOCOL,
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
    const installPath = join(fixture.dir, ".web-tops", "out", "workspace", "install.json");
    expect(JSON.parse(readFileSync(installPath, "utf8"))).toEqual({
      command: "bun install --frozen-lockfile",
      code: 0,
    });
    const runCalls = vi.mocked(runGate).mock.calls;
    expect(runCalls).toHaveLength(2);
    for (const [input] of runCalls) {
      expect(input.config.hygiene.steps.install).toEqual({
        enabled: false,
        reason: "workspace-root installs once at root",
      });
      expect(input.workspaceInstall).toEqual({ installPath, lockfileTracked: false });
    }
    expect(vi.mocked(rollupWorkspace).mock.calls).toHaveLength(1);
  });

  it("reports whether the root bun.lock exists and is tracked, and hands the install artifact to members", async () => {
    const fixture = workspace();
    writeFileSync(join(fixture.dir, "bun.lock"), "{}\n");
    const base = recorder({ code: 0, stdout: "ok", stderr: "" });
    const listed: { readonly args: readonly string[]; readonly options: unknown }[] = [];
    const refusingGit: Exec = (command, args, options) => {
      if (command !== "git" || args[0] !== "ls-files") {
        return base.time(command, args, options);
      }
      listed.push({ args, options });
      return Promise.resolve({ code: 1, stdout: "", stderr: "not tracked" });
    };
    vi.mocked(runGate).mockClear();
    await runWorkspaceGate({
      root: fixture.root,
      members: fixture.members,
      rootConfig: fixture.rootConfig,
      options: OPTIONS,
      env: {},
      exec: refusingGit,
      now: () => 1_700_000_000_000,
      layers: fakeLayers,
    });
    expect(firstOf(vi.mocked(runGate).mock.calls)[0].workspaceInstall).toMatchObject({
      lockfileTracked: false,
    });
    expect(listed).toEqual([
      {
        args: ["ls-files", "--error-unmatch", "--", "bun.lock"],
        options: { cwd: fixture.dir, env: {} },
      },
    ]);
    vi.mocked(runGate).mockClear();
    await runWorkspaceGate({
      root: fixture.root,
      members: fixture.members,
      rootConfig: fixture.rootConfig,
      options: OPTIONS,
      env: {},
      exec: base.time,
      now: () => 1_700_000_000_000,
      layers: fakeLayers,
    });
    expect(firstOf(vi.mocked(runGate).mock.calls)[0].workspaceInstall).toMatchObject({
      lockfileTracked: true,
    });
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
    expect(
      JSON.parse(
        readFileSync(join(fixture.dir, ".web-tops", "out", "workspace", "install.json"), "utf8"),
      ),
    ).toEqual({ command: "bun install --frozen-lockfile", code: 1 });
    for (const member of fixture.members) {
      const text = readFileSync(member.reportPath, "utf8");
      expect(text).toContain('"rule": "install-failed"');
      expect(text).toContain('"verdict": "not-run"');
    }
  });

  it("synthesizes failing member reports with mapped gates, reasons and counts", () => {
    const fixture = workspace();
    const report = synthReport(fixture.members[0], "offline", OPTIONS);
    expect(report.enforced).toBe(true);
    expect(report.base).toBe("origin/main");
    expect(report.only).toBeNull();
    expect(report.layers.map((layer) => [layer.id, layer.gate])).toEqual([
      ["hygiene", 1],
      ["tests", 2],
      ["coverage", 3],
      ["crap", 4],
      ["mutation", 5],
      ["build-output", 6],
      ["laws", "laws"],
    ]);
    expect(report.counts).toEqual({
      in_range: 7,
      ran: 1,
      failed: 7,
      not_evaluated: 0,
      required_not_evaluated: 0,
    });
    const hygiene = report.layers.find((layer) => layer.id === "hygiene");
    expect(hygiene).toMatchObject({
      verdict: "fail",
      required: true,
      artifacts: [],
      duration_ms: 0,
      metrics: {},
      findings: [
        {
          tool: "bun",
          rule: "install-failed",
          verdict: "fail",
          message: "bun install --frozen-lockfile failed: offline",
        },
      ],
    });
    expect("reason" in (hygiene ?? {})).toBe(false);
    for (const layer of report.layers.filter((one) => one.id !== "hygiene")) {
      expect(layer.verdict).toBe("not-run");
      expect(layer.reason).toBe("stopped: install failed");
      expect(layer.findings).toEqual([]);
      expect(layer.metrics).toEqual({});
      expect(layer.artifacts).toEqual([]);
    }
  });

  it("marks required layers from the member profile and advisory enforcement", () => {
    const fixture = workspace();
    const base = fixture.members[0];
    const cli: WorkspaceMember = {
      ...base,
      config: { ...base.config, class: "cli", enforce: "advisory" },
    };
    const cliReport = synthReport(cli, "x", { ...OPTIONS, base: "origin/cli", only: "tests" });
    expect(cliReport.enforced).toBe(false);
    expect(cliReport.enforce).toBe("advisory");
    expect(cliReport.base).toBe("origin/cli");
    expect(cliReport.only).toBe("tests");
    expect(cliReport.layers.find((layer) => layer.id === "hygiene")?.required).toBe(true);
    expect(cliReport.layers.find((layer) => layer.id === "build-output")?.required).toBe(false);
    const configOnly: WorkspaceMember = {
      ...base,
      config: { ...base.config, class: "config-only" },
    };
    const none = synthReport(configOnly, "x", OPTIONS);
    for (const layer of none.layers) expect(layer.required).toBe(false);
    expect(none.enforced).toBe(true);
  });

  it("formats install failure reasons from failure, stderr, stdout and exit codes", () => {
    expect(installReason({ code: 1, stdout: "", stderr: "  offline \n" })).toBe("exit 1: offline");
    expect(installReason({ code: 1, stdout: "  out  ", stderr: "   " })).toBe("exit 1: out");
    expect(installReason({ code: 1, stdout: "", stderr: "" })).toBe("exit 1");
    expect(installReason({ code: null, stdout: "", stderr: "" })).toBe("exit no exit code");
    expect(installReason({ code: 2, stdout: "", stderr: "", failure: "tool-missing" })).toBe(
      "tool-missing",
    );
  });

  it("runs members with derived options, cleans stale output and writes member reports", async () => {
    const fixture = workspace();
    const first = fixture.members[0];
    const withBase: WorkspaceMember = {
      ...first,
      gateConfig: { ...first.gateConfig, base: "origin/member" },
    };
    const stale = join(first.dir, ".web-tops", "out", "stale.txt");
    mkdirSync(join(first.dir, ".web-tops", "out"), { recursive: true });
    writeFileSync(stale, "old");
    const { time } = recorder({ code: 0, stdout: "ok", stderr: "" });
    vi.mocked(runGate).mockClear();
    const reports = await runMembers({
      members: [withBase, fixture.members[1]],
      options: { ...OPTIONS, base: "origin/cli", only: "tests", dryRun: true },
      env: {},
      exec: time,
      now: () => 1_700_000_000_000,
      layers: fakeLayers,
    });
    expect(reports).toHaveLength(2);
    const calls = vi.mocked(runGate).mock.calls;
    expect(calls).toHaveLength(2);
    const firstCall = firstOf(calls)[0];
    expect(firstCall.options).toEqual({
      maxTier: 1,
      keepGoing: false,
      json: false,
      dryRun: false,
      all: false,
      only: "tests",
      base: "origin/cli",
    });
    expect(firstCall.config.hygiene.steps.install).toEqual({
      enabled: false,
      reason: INSTALL_REASON,
    });
    expect("workspaceInstall" in firstCall).toBe(false);
    expect(firstCall.cwd).toBe(first.dir);
    expect(firstCall.outDir).toBe(join(first.dir, ".web-tops", "out"));
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(first.reportPath)).toBe(true);
    expect(JSON.parse(readFileSync(first.reportPath, "utf8"))).toMatchObject({
      report_version: "2.7.0",
    });
    expect(derivedConfig(first).hygiene.steps.install).toEqual({
      enabled: false,
      reason: INSTALL_REASON,
    });
    const described = await firstCall.describe?.();
    expect(described?.node).toBe("24.15.0");
  });

  it("falls back to the member base and omits absent optional options", async () => {
    const fixture = workspace();
    const first = fixture.members[0];
    const withBase: WorkspaceMember = {
      ...first,
      gateConfig: { ...first.gateConfig, base: "origin/member" },
    };
    const { time } = recorder({ code: 0, stdout: "ok", stderr: "" });
    vi.mocked(runGate).mockClear();
    await runMembers({
      members: [withBase],
      options: OPTIONS,
      env: {},
      exec: time,
      now: () => 1_700_000_000_000,
      layers: fakeLayers,
    });
    const firstCall = firstOf(vi.mocked(runGate).mock.calls)[0];
    expect(firstCall.options).toEqual({
      maxTier: 1,
      keepGoing: false,
      json: false,
      dryRun: false,
      all: false,
      base: "origin/member",
    });
    expect("only" in firstCall.options).toBe(false);
    vi.mocked(runGate).mockClear();
    await runMembers({
      members: [fixture.members[1]],
      options: OPTIONS,
      env: {},
      exec: time,
      now: () => 1_700_000_000_000,
      layers: fakeLayers,
    });
    const secondCall = firstOf(vi.mocked(runGate).mock.calls)[0];
    expect(secondCall.options).toEqual({
      maxTier: 1,
      keepGoing: false,
      json: false,
      dryRun: false,
      all: false,
    });
    expect("base" in secondCall.options).toBe(false);
    expect(existsSync(join(fixture.members[1].dir, ".web-tops", "out"))).toBe(true);
  });

  it("describes the root, omits absent problems and writes the root report", async () => {
    const fixture = workspace();
    const sentinel = join(fixture.dir, "node_modules", "Stryker was here");
    mkdirSync(sentinel, { recursive: true });
    writeFileSync(join(sentinel, "package.json"), JSON.stringify({ version: "9.9.9" }));
    const { time } = recorder({ code: 0, stdout: "ok", stderr: "" });
    vi.mocked(runGate).mockClear();
    vi.mocked(rollupWorkspace).mockClear();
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
    expect(result.exitCode).toBe(0);
    const input = firstOf(vi.mocked(rollupWorkspace).mock.calls)[0];
    expect(input.run).toEqual({
      root: ".",
      sha: "a".repeat(40),
      bun: "1.4.4",
      node: "24.15.0",
      tools: {},
    });
    expect("problems" in input).toBe(false);
    const written: unknown = JSON.parse(
      readFileSync(join(fixture.dir, ".web-tops", "report.json"), "utf8"),
    );
    expect(written).toMatchObject({ report_version: "2.7.0", class: "workspace-root" });
  });

  it("passes problems and a custom report path and uses an injected root description", async () => {
    const fixture = workspace();
    const { time } = recorder({ code: 0, stdout: "ok", stderr: "" });
    const run = {
      root: ".",
      sha: "b".repeat(40),
      bun: "1.0.0",
      node: "24.0.0",
      tools: { eslint: "10.0.0" },
    };
    const reportPath = join(fixture.dir, ".web-tops", "custom.json");
    const problems = [{ path: "/workspace", message: "broken" }];
    vi.mocked(rollupWorkspace).mockClear();
    const result = await runWorkspaceGate({
      root: fixture.root,
      members: fixture.members,
      rootConfig: fixture.rootConfig,
      options: OPTIONS,
      env: {},
      exec: time,
      now: () => 1_700_000_000_000,
      layers: fakeLayers,
      reportPath,
      problems,
      describeRoot: () => Promise.resolve(run),
    });
    expect(result.exitCode).toBe(0);
    const input = firstOf(vi.mocked(rollupWorkspace).mock.calls)[0];
    expect(input.problems).toEqual(problems);
    expect(input.run).toEqual(run);
    expect(existsSync(reportPath)).toBe(true);
    expect(existsSync(join(fixture.dir, ".web-tops", "report.json"))).toBe(false);
  });
});
