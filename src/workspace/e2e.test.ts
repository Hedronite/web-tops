import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  REPORT_VERSION,
  validateReport,
  type GateReport,
  type LayerReport,
  type MemberSummary,
} from "../config/report.ts";
import type { GateOptions } from "../gate/types.ts";
import { runWorkspaceGate } from "./run.ts";
import { conductorFixture, type ConductorFixture } from "./test-support-e2e-conductor.ts";
import {
  recordingExec,
  runGateCli,
  runGateDryRunCli,
  type Call,
  type CliRun,
} from "./test-support-e2e-exec.ts";
import { fakeLayers, type E2eBehavior } from "./test-support-e2e-layers.ts";
import {
  buildWorkspace,
  cleanupTemp,
  cliBaseline,
  memberPackage,
  memberYaml,
  rootPackage,
  rootYaml,
  tempWorkspace,
  writeFile,
  writeMember,
  type MemberSpec,
} from "./test-support-e2e.ts";

afterEach(cleanupTemp);

const CLI_MEMBER: MemberSpec = {
  dir: "packages/b",
  packageName: "@demo/cli",
  cls: "cli",
  enforce: "ratchet",
  baseline: cliBaseline("@demo/cli"),
};
const LIB_MEMBER: MemberSpec = {
  dir: "packages/a",
  packageName: "@demo/lib",
  cls: "ts-library",
  enforce: "hard",
};
const OPTIONS: GateOptions = {
  maxTier: 1,
  keepGoing: false,
  json: false,
  dryRun: false,
  all: false,
};

function expectValid(value: unknown): GateReport {
  const checked = validateReport(value);
  if (!checked.ok) {
    throw new Error(
      checked.problems.map((problem) => `${problem.pointer}: ${problem.message}`).join("; "),
    );
  }
  return checked.value;
}

function layerOf(report: GateReport, id: string): LayerReport {
  const layer = report.layers.find((one) => one.id === id);
  if (layer === undefined) throw new Error(`missing layer ${id}`);
  return layer;
}

function membersOf(report: GateReport): readonly MemberSummary[] {
  const members = report.members;
  if (members === undefined) throw new Error("missing members");
  return members;
}

function readReport(path: string): GateReport {
  return expectValid(JSON.parse(readFileSync(path, "utf8")));
}

function assertInstalls(calls: readonly Call[], dir: string): void {
  const installs = calls.filter((call) => call.command === "bun" && call.args[0] === "install");
  expect(installs).toEqual([{ command: "bun", args: ["install", "--frozen-lockfile"], cwd: dir }]);
}

function assertNoNestedGate(calls: readonly Call[]): void {
  const nested = calls.filter(
    (call) => call.command === "bun" && call.args.some((arg) => arg.endsWith("main.ts")),
  );
  expect(nested).toEqual([]);
}

function assertMemberReports(fixture: ConductorFixture): void {
  for (const member of fixture.members) {
    const report = readReport(member.reportPath);
    expect(report.passed).toBe(true);
    expect(layerOf(report, "hygiene").findings).toContainEqual(
      expect.objectContaining({
        rule: "step:install",
        verdict: "skip",
        message: "workspace-root installs once at root",
      }),
    );
  }
}

function assertHappyReport(root: GateReport): void {
  expect(root.report_version).toBe(REPORT_VERSION);
  expect(root.report_version).toBe("2.7.0");
  expect(root.class).toBe("workspace-root");
  expect(root.passed).toBe(true);
  expect(root.layers.map((layer) => layer.id)).toEqual([
    "hygiene",
    "tests",
    "coverage",
    "crap",
    "mutation",
    "build-output",
    "laws",
  ]);
  expect(
    membersOf(root).map((member) => [
      member.root,
      member.package,
      member.class,
      member.enforce,
      member.passed,
      member.report_path,
    ]),
  ).toEqual([
    ["packages/a", "@demo/lib", "ts-library", "hard", true, "packages/a/.web-tops/report.json"],
    ["packages/b", "@demo/cli", "cli", "ratchet", true, "packages/b/.web-tops/report.json"],
  ]);
  const notes = layerOf(root, "hygiene").findings.filter((finding) => finding.rule === "note");
  expect(notes.map((finding) => finding.file)).toEqual([
    "packages/a/src/index.ts",
    "packages/b/src/index.ts",
  ]);
  expect(new Set(notes.map((finding) => finding.fingerprint)).size).toBe(2);
}

function assertFirstRatchet(root: GateReport): void {
  expect(membersOf(root).map((member) => [member.root, member.enforce, member.passed])).toEqual([
    ["packages/a", "hard", true],
    ["packages/b", "ratchet", true],
  ]);
}

function assertSecondRatchet(root: GateReport): void {
  expect(root.passed).toBe(false);
  expect(membersOf(root).map((member) => [member.root, member.passed])).toEqual([
    ["packages/a", true],
    ["packages/b", false],
  ]);
  const crap = layerOf(root, "crap");
  expect(crap.verdict).toBe("refuse");
  expect(crap.findings.map((finding) => finding.rule)).toContain("ratchet-crap-up");
  const coverage = layerOf(root, "coverage");
  expect(coverage.findings.map((finding) => finding.rule)).toContain("ratchet-coverage-down");
}

function assertFailingMember(root: GateReport): void {
  expect(root.passed).toBe(false);
  expect(membersOf(root).map((member) => [member.root, member.passed])).toEqual([
    ["packages/a", false],
    ["packages/b", true],
  ]);
  const tests = layerOf(root, "tests");
  expect(tests.verdict).toBe("fail");
  expect(tests.findings.map((finding) => finding.file)).toEqual(["packages/a/src/index.ts"]);
}

function assertNoReports(dir: string): void {
  expect(existsSync(join(dir, ".web-tops/report.json"))).toBe(false);
  expect(existsSync(join(dir, "packages/a/.web-tops/report.json"))).toBe(false);
}

function refused(result: CliRun, message: string, dir: string): void {
  expect(result.status).toBe(2);
  expect(result.stderr).toContain(message);
  assertNoReports(dir);
}

function request(
  fixture: ConductorFixture,
  exec: ReturnType<typeof recordingExec>["exec"],
  behavior: E2eBehavior,
) {
  return {
    root: fixture.root,
    members: fixture.members,
    rootConfig: fixture.rootConfig,
    options: OPTIONS,
    env: { ...process.env, WEBTOPS_GATE_ROOTS: fixture.dir },
    exec,
    now: () => 1_700_000_000_000,
    layers: (config: Parameters<typeof fakeLayers>[0]) => fakeLayers(config, behavior),
  };
}

describe.each(["array", "object"] as const)("G2b multi-package workspace (%s form)", (form) => {
  it("discovers mixed members, installs once, keeps configs untouched and writes valid reports", async () => {
    const built = buildWorkspace({ form, members: [LIB_MEMBER, CLI_MEMBER] });
    const dryRun = runGateDryRunCli(built.dir);
    expect(dryRun.status).toBe(0);
    expect(dryRun.stdout).toContain("packages/a");
    expect(dryRun.stdout).toContain("packages/b");
    expect(dryRun.stdout).toContain("ts-library");
    expect(dryRun.stdout).toContain("cli");
    assertNoReports(built.dir);
    const fixture = conductorFixture({ form, members: [LIB_MEMBER, CLI_MEMBER] });
    const { exec, calls } = recordingExec();
    const configPaths = fixture.members.map((member) => join(member.dir, "web-tops.yaml"));
    const before = configPaths.map((path) => readFileSync(path, "utf8"));
    const result = await runWorkspaceGate(
      request(fixture, exec, { annotate: true, crapNew: true }),
    );
    assertInstalls(calls, fixture.dir);
    assertNoNestedGate(calls);
    expect(configPaths.map((path) => readFileSync(path, "utf8"))).toEqual(before);
    expect(before.join("\n")).not.toContain("workspace-root installs once at root");
    expect(result.exitCode).toBe(0);
    assertHappyReport(expectValid(result.report));
    assertMemberReports(fixture);
  });
});

describe("G2b member-scoped ratchet", () => {
  it("uses each member's own baseline and class cap and refuses only the raised member", async () => {
    const fixture = conductorFixture({ form: "array", members: [LIB_MEMBER, CLI_MEMBER] });
    const { exec } = recordingExec();
    const run = (behavior: E2eBehavior) => runWorkspaceGate(request(fixture, exec, behavior));
    const first = await run({ crapNew: true });
    expect(first.exitCode).toBe(0);
    assertFirstRatchet(expectValid(first.report));
    const second = await run({ crapNew: true, raised: true, coverageHit: 1 });
    expect(second.exitCode).toBe(1);
    assertSecondRatchet(expectValid(second.report));
    expect(existsSync(join(fixture.dir, "packages/a/.web-tops/baseline.json"))).toBe(false);
    expect(existsSync(join(fixture.dir, "packages/b/.web-tops/baseline.json"))).toBe(true);
  });

  it("reports a failing member in the aggregate while still reporting the passing member", async () => {
    const fixture = conductorFixture({ form: "object", members: [LIB_MEMBER, CLI_MEMBER] });
    const { exec } = recordingExec();
    const result = await runWorkspaceGate(request(fixture, exec, { failPackage: "@demo/lib" }));
    expect(result.exitCode).toBe(1);
    assertFailingMember(expectValid(result.report));
    expect(readReport(join(fixture.dir, "packages/b/.web-tops/report.json")).passed).toBe(true);
  });
});

describe("G2b workspace discovery red plants through the CLI", () => {
  it("refuses a missing member config with exit 2 and writes no reports", () => {
    const dir = tempWorkspace();
    writeFile(dir, "package.json", rootPackage(["packages/*"]));
    writeFile(dir, "web-tops.yaml", rootYaml());
    writeMember(dir, LIB_MEMBER);
    writeMember(dir, { ...LIB_MEMBER, dir: "packages/b", packageName: "@demo/b" });
    rmSync(join(dir, "packages/b/web-tops.yaml"));
    refused(runGateCli(dir), "workspace member packages/b: missing web-tops.yaml", dir);
  });

  it("refuses duplicate package names with exit 2 naming both roots", () => {
    const dir = tempWorkspace();
    writeFile(dir, "package.json", rootPackage(["packages/*"]));
    writeFile(dir, "web-tops.yaml", rootYaml());
    writeMember(dir, LIB_MEMBER);
    writeMember(dir, { ...LIB_MEMBER, dir: "packages/b", packageName: "@demo/lib" });
    refused(runGateCli(dir), 'duplicate package "@demo/lib" in packages/a and packages/b', dir);
  });

  it("refuses a symlink member that escapes the workspace root", () => {
    const dir = tempWorkspace();
    const outside = tempWorkspace();
    writeFile(dir, "package.json", rootPackage(["packages/*"]));
    writeFile(dir, "web-tops.yaml", rootYaml());
    writeMember(dir, LIB_MEMBER);
    writeFile(outside, "package.json", memberPackage("@demo/escape"));
    writeFile(outside, "web-tops.yaml", memberYaml("@demo/escape", "ts-library", "hard"));
    mkdirSync(join(dir, "packages"), { recursive: true });
    symlinkSync(outside, join(dir, "packages", "escape"), "dir");
    refused(runGateCli(dir), "symlink escape: outside workspace root", dir);
  });
});
