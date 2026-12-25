import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { validateReport, type GateReport, type MemberSummary } from "../config/report.ts";
import { PROTOCOL } from "../config/protocol.ts";

const KIT = resolve(import.meta.dirname, "../..");
const MAIN = join(KIT, "src", "cli", "main.ts");
const made: string[] = [];

afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

function put(dir: string, path: string, text: string): void {
  const target = join(dir, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
}

function whichBun(): string {
  const found = spawnSync("which", ["bun"], { encoding: "utf8" });
  const path = found.stdout.trim();
  if (found.status !== 0 || path === "") throw new Error("bun is not on PATH");
  return path;
}

function git(cwd: string, args: readonly string[]): string {
  const result = spawnSync(
    "git",
    [
      "-c",
      "user.name=VirtualMachinist",
      "-c",
      "user.email=252028890+VirtualMachinist@users.noreply.github.com",
      ...args,
    ],
    { cwd, encoding: "utf8", env: process.env },
  );
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

const MEMBER_YAML = (name: string): string => `protocol: "${PROTOCOL}"
version: "1.0.0"
package: ${name}
class: ts-library
enforce: ratchet
baseline: .web-tops/baseline.json
report:
  path: .web-tops/report.json
gates:
  hygiene:
    install: { enabled: false, reason: "fixture" }
    tsc: { enabled: false, reason: "fixture" }
    eslint: { enabled: false, reason: "fixture" }
    format: { enabled: false, reason: "fixture" }
    dependency_cruiser: { enabled: false, reason: "fixture" }
    audit: { enabled: false, reason: "fixture" }
layers:
  package_exports: { enabled: false, reason: "fixture" }
`;

const ROOT_YAML = `protocol: "${PROTOCOL}"
version: "1.0.0"
package: root-pkg
class: workspace-root
enforce: hard
baseline: .web-tops/baseline.json
report:
  path: .web-tops/report.json
`;

interface Fixture {
  readonly root: string;
  readonly shim: string;
  readonly bun: string;
  readonly base: string;
}

interface FixtureOptions {
  readonly changeA?: boolean;
  readonly rootNote?: boolean;
  readonly installExit?: number;
}

function writeShim(dir: string, bun: string, installExit: number): string {
  const shimDir = join(dir, "shim");
  mkdirSync(shimDir, { recursive: true });
  const shim = join(shimDir, "bun");
  writeFileSync(
    shim,
    `#!/bin/sh\nif [ "$1" = "install" ]; then exit ${String(installExit)}; fi\nif [ "$1" = "audit" ]; then printf '{}\\n'; exit 0; fi\nexec "${bun}" "$@"\n`,
  );
  chmodSync(shim, 0o755);
  return shimDir;
}

function writeMember(
  root: string,
  letter: string,
  dependencies: Readonly<Record<string, string>>,
): void {
  const name = `member-${letter}`;
  put(
    root,
    `packages/${letter}/package.json`,
    `${JSON.stringify({ name, version: "1.0.0", dependencies })}\n`,
  );
  put(root, `packages/${letter}/web-tops.yaml`, MEMBER_YAML(name));
  put(root, `packages/${letter}/src/index.ts`, "export const value = 1;\n");
}

function installExitOf(options: FixtureOptions): number {
  return options.installExit ?? 0;
}

function applyFixtureOptions(root: string, options: FixtureOptions): void {
  if (options.changeA === true) {
    put(root, "packages/a/src/index.ts", "export const value = 2;\n");
    git(root, ["add", "."]);
    git(root, ["commit", "-qm", "change a"]);
  }
  if (options.rootNote === true) put(root, "root-note.txt", "shared change\n");
}

function makeFixture(options: FixtureOptions = {}): Fixture {
  const root = tempDir("wt-changed-cli-");
  const bun = whichBun();
  const shimDir = writeShim(root, bun, installExitOf(options));
  put(root, "package.json", '{"name":"root-pkg","private":true,"workspaces":["packages/*"]}\n');
  put(root, "web-tops.yaml", ROOT_YAML);
  put(root, ".gitignore", ".web-tops/\n");
  writeMember(root, "a", {});
  writeMember(root, "b", { "member-a": "workspace:*" });
  writeMember(root, "c", {});
  git(root, ["init", "-q", "-b", "main"]);
  git(root, ["add", "."]);
  git(root, ["commit", "-qm", "base"]);
  const base = git(root, ["rev-parse", "HEAD"]);
  applyFixtureOptions(root, options);
  return { root, shim: shimDir, bun, base };
}

interface CliResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function cli(fixture: Fixture, args: readonly string[], cwd = fixture.root): CliResult {
  const result = spawnSync(fixture.bun, [MAIN, ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: [fixture.shim, process.env["PATH"] ?? ""].join(":"),
      CI: "true",
      GITHUB_ACTIONS: "true",
      WEBTOPS_GATE_ROOTS: "/tmp/outer",
    },
    timeout: 120_000,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function readReport(path: string): GateReport {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  const checked = validateReport(parsed);
  if (!checked.ok)
    throw new Error(checked.problems.map((p) => `${p.pointer}: ${p.message}`).join("; "));
  return checked.value;
}

function membersOf(report: GateReport): readonly MemberSummary[] {
  if (report.members === undefined) throw new Error("missing members");
  return report.members;
}

function rootReportPath(fixture: Fixture): string {
  return join(fixture.root, ".web-tops", "report.json");
}

function memberReportPath(fixture: Fixture, letter: string): string {
  return join(fixture.root, "packages", letter, ".web-tops", "report.json");
}

function normalized(report: GateReport): unknown {
  const parsed: unknown = JSON.parse(
    JSON.stringify(report, (key, value: unknown) => (key === "duration_ms" ? 0 : value)),
  );
  return parsed;
}

function expectCli(fixture: Fixture, args: readonly string[]): CliResult {
  const result = cli(fixture, args);
  if (result.status !== 0) {
    throw new Error(
      `webtops ${args.join(" ")} exited ${String(result.status)}\n${result.stdout}\n${result.stderr}`,
    );
  }
  return result;
}

function skippedMap(report: GateReport): readonly (readonly [string, boolean])[] {
  return membersOf(report).map((member) => [member.root, member.skipped === true] as const);
}

function assertSkippedMember(fixture: Fixture, report: GateReport): void {
  const skipped = membersOf(report).find((member) => member.root === "packages/c");
  expect(skipped).toMatchObject({
    root: "packages/c",
    skipped: true,
    skip_reason: `no files changed since ${fixture.base}`,
    passed: true,
    exit_code: 0,
    counts: { in_range: 0, ran: 0, failed: 0, not_evaluated: 0, required_not_evaluated: 0 },
  });
  const memberReport = readReport(memberReportPath(fixture, "c"));
  expect(memberReport).toMatchObject({
    skipped: true,
    skip_reason: `no files changed since ${fixture.base}`,
    passed: true,
    exit_code: 0,
  });
  expect(memberReport.layers.every((layer) => layer.verdict === "skip")).toBe(true);
  expect(readReport(memberReportPath(fixture, "a")).skipped).not.toBe(true);
}

function changedArgs(fixture: Fixture, extra: readonly string[] = []): readonly string[] {
  return [
    "gate",
    "--changed",
    "--base",
    fixture.base,
    "--max-tier",
    "1",
    "--only",
    "hygiene",
    ...extra,
  ];
}

/** Real CLI E2E only: never runs inside Stryker workers or scope-coverage probing. */
const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;
const scopeCoverage = process.env["WEBTOPS_SCOPE_COVERAGE"] === "1";

describe.skipIf(insideStryker || scopeCoverage)("G2c workspace --changed real CLI E2E", () => {
  it("skips an unchanged member and gates the changed member plus its reverse dependency", () => {
    const fixture = makeFixture({ changeA: true });
    expectCli(fixture, changedArgs(fixture));
    const report = readReport(rootReportPath(fixture));
    expect(report.passed).toBe(true);
    expect(skippedMap(report)).toEqual([
      ["packages/a", false],
      ["packages/b", false],
      ["packages/c", true],
    ]);
    assertSkippedMember(fixture, report);
  }, 120_000);

  it("forces a full run when an untracked root file changes", () => {
    const fixture = makeFixture({ rootNote: true });
    expectCli(fixture, changedArgs(fixture));
    const report = readReport(rootReportPath(fixture));
    expect(report.passed).toBe(true);
    expect(skippedMap(report)).toEqual([
      ["packages/a", false],
      ["packages/b", false],
      ["packages/c", false],
    ]);
  }, 120_000);

  it("matches unsharded --changed parity through --shard i/n --changed and --join", () => {
    const fixture = makeFixture({ changeA: true });
    expectCli(fixture, changedArgs(fixture));
    const expected = normalized(readReport(rootReportPath(fixture)));
    rmSync(rootReportPath(fixture), { force: true });
    const shardDir = join(fixture.root, ".web-tops", "out", "workspace");

    expectCli(fixture, changedArgs(fixture, ["--shard", "1/2"]));
    expect(existsSync(rootReportPath(fixture))).toBe(false);
    const partialText = readFileSync(join(shardDir, "shard-1.json"), "utf8");
    expect(partialText).toContain('"changed": true');
    expect(partialText).toContain('"skip_reason": "no files changed since ');
    expectCli(fixture, changedArgs(fixture, ["--shard", "2/2"]));

    const mismatch = cli(fixture, [
      "gate",
      "--base",
      fixture.base,
      "--max-tier",
      "1",
      "--only",
      "hygiene",
      "--join",
      shardDir,
    ]);
    expect(mismatch.status).toBe(2);
    expect(mismatch.stderr).toContain("changed differs from the joining options");

    expectCli(fixture, changedArgs(fixture, ["--join", shardDir]));
    const joined = readReport(rootReportPath(fixture));
    expect(normalized(joined)).toEqual(expected);
    expect(skippedMap(joined)).toEqual([
      ["packages/a", false],
      ["packages/b", false],
      ["packages/c", true],
    ]);
  }, 120_000);

  it("fails closed with exit 2 on a missing base", () => {
    const fixture = makeFixture();
    const result = cli(fixture, [
      "gate",
      "--changed",
      "--base",
      "origin/no-such-base",
      "--max-tier",
      "1",
      "--only",
      "hygiene",
    ]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("the base origin/no-such-base does not exist in this checkout");
    expect(existsSync(rootReportPath(fixture))).toBe(false);
  }, 120_000);

  it("fails closed with exit 2 on a shallow clone", () => {
    const fixture = makeFixture();
    const cloneDir = tempDir("wt-changed-shallow-");
    const cloned = spawnSync(
      "git",
      ["clone", "-q", "--depth", "1", `file://${fixture.root}`, cloneDir],
      {
        encoding: "utf8",
      },
    );
    if (cloned.status !== 0) throw new Error(cloned.stderr);
    const result = cli(
      fixture,
      ["gate", "--changed", "--base", "HEAD", "--max-tier", "1", "--only", "hygiene"],
      cloneDir,
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("this is a shallow clone");
    expect(existsSync(join(cloneDir, ".web-tops", "report.json"))).toBe(false);
  }, 120_000);

  it("fails all members as not skipped when root install fails", () => {
    const fixture = makeFixture({ installExit: 1 });
    const result = cli(fixture, changedArgs(fixture));
    expect(result.status).toBe(1);
    const report = readReport(rootReportPath(fixture));
    expect(report.passed).toBe(false);
    expect(skippedMap(report)).toEqual([
      ["packages/a", false],
      ["packages/b", false],
      ["packages/c", false],
    ]);
    for (const member of membersOf(report)) {
      expect(member.passed).toBe(false);
      expect(member.exit_code).toBe(1);
    }
    expect(readReport(memberReportPath(fixture, "c")).skipped).not.toBe(true);
  }, 120_000);
});
