import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeBaseline } from "../baseline/write.ts";
import { runBaselineCli } from "../cli/baseline.ts";
import { buildReport } from "../config/test-support-report.ts";
import type * as ReportModule from "../config/report.ts";
import type { WebTopsConfig } from "../config/types.ts";
import type * as ValidateModule from "../config/validate.ts";
import { gateCommand, type GateDeps } from "../gate/command.ts";
import type { RanReport } from "../gate/runner.ts";
import { cfg, fakeBuiltins, memoryIo, parseReport } from "../gate/testkit.ts";
import { discoverWorkspace } from "../workspace/discover.ts";
import { runWorkspaceGate } from "../workspace/run.ts";
import type { WorkspaceMember, WorkspaceRoot } from "../workspace/types.ts";
import { PROTOCOL } from "../config/protocol.ts";

vi.mock("../workspace/discover.ts", () => ({ discoverWorkspace: vi.fn() }));
vi.mock("../workspace/run.ts", () => ({ runWorkspaceGate: vi.fn() }));
vi.mock("../report/text.ts", () => ({
  formatText: vi.fn((report: { readonly class: string }) => `text report ${report.class}\n`),
}));
vi.mock("../config/report.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof ReportModule>();
  return {
    ...actual,
    validateReport: vi.fn(() => ({ ok: true, value: { class: "workspace-root" } })),
  };
});
vi.mock("../config/validate.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof ValidateModule>();
  return {
    ...actual,
    loadConfig: vi.fn(() => ({ ok: true, value: { class: "workspace-root" } })),
  };
});

const root = resolve(import.meta.dirname, "../..");
const cli = join(root, "src/cli/main.ts");
const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  vi.mocked(discoverWorkspace).mockReset();
  vi.mocked(runWorkspaceGate).mockReset();
});

const ROOT_YAML = `protocol: "${PROTOCOL}"\nversion: "1.0.0"\npackage: root-pkg\nclass: workspace-root\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n`;
const MEMBER_YAML = `protocol: "${PROTOCOL}"\nversion: "1.0.0"\npackage: pkg-a\nclass: ts-library\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n`;

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-wiring-"));
  made.push(dir);
  writeFileSync(join(dir, "web-tops.yaml"), ROOT_YAML);
  return dir;
}

function webConfig(packageName: string, className: "workspace-root" | "ts-library"): WebTopsConfig {
  return {
    protocol: PROTOCOL,
    version: "1.0.0",
    package: packageName,
    class: className,
    enforce: "hard",
    baseline: ".web-tops/baseline.json",
    report: { path: ".web-tops/report.json" },
  };
}

function discoveryFor(dir: string) {
  const memberDir = join(dir, "packages", "a");
  const member: WorkspaceMember = {
    root: "packages/a",
    dir: memberDir,
    real: memberDir,
    package: "pkg-a",
    config: webConfig("pkg-a", "ts-library"),
    gateConfig: cfg(),
    reportPath: join(memberDir, ".web-tops", "report.json"),
    reportPathRelative: "packages/a/.web-tops/report.json",
  };
  const rootConfig: WorkspaceRoot = {
    dir,
    real: dir,
    config: webConfig("root-pkg", "workspace-root"),
    package: "root-pkg",
    protocol: PROTOCOL,
  };
  return { ok: true as const, root: rootConfig, members: [member] };
}

function fakeReport(): RanReport {
  const report: RanReport = { ...buildReport(), class: "workspace-root", exit_code: 0 };
  return report;
}

function harness(dir: string, overrides: Partial<GateDeps> = {}) {
  const io = memoryIo();
  const deps: GateDeps = {
    cwd: dir,
    env: {},
    exec: () => Promise.resolve({ code: 0, stdout: "", stderr: "" }),
    versions: { bun: "1.4.4" },
    loadConfig: () => Promise.resolve({ ok: true, config: cfg({ class: "workspace-root" }) }),
    layers: () => fakeBuiltins([]),
    now: () => 1000,
    ...overrides,
  };
  return { io, deps, run: (argv: readonly string[]) => gateCommand(argv, io, deps) };
}

function run(dir: string, args: readonly string[]) {
  const env = { ...process.env };
  delete env["WEBTOPS_GATE_ROOTS"];
  delete env["CI"];
  delete env["GITHUB_ACTIONS"];
  return spawnSync("bun", [cli, ...args], { cwd: dir, encoding: "utf8", env });
}

describe("G2a-3b workspace-root refusals", () => {
  it("refuses --join-tests with exit 2", () => {
    const result = run(project(), ["gate", "--join-tests", "tests"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(
      "workspace-root does not support --join-tests; run each member's gate",
    );
  });

  it("refuses workspace-root baseline with exit 2 before reading a report", () => {
    const result = run(project(), ["baseline"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(
      "workspace-root has no baseline; each member owns its baseline",
    );
  });

  it("prints discovered members for dry-run without writing a report", () => {
    const dir = project();
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "root-pkg", workspaces: ["packages/*"] }),
    );
    const member = join(dir, "packages", "a");
    mkdirSync(member, { recursive: true });
    writeFileSync(join(member, "web-tops.yaml"), MEMBER_YAML);
    const result = run(dir, ["gate", "--dry-run"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("packages/a");
    expect(result.stdout).toContain("ts-library");
    expect(existsSync(join(dir, ".web-tops/report.json"))).toBe(false);
  });

  it("refuses invalid and tracked workspace-root report targets in-process", async () => {
    const invalid = harness(project(), {
      loadConfig: () =>
        Promise.resolve({
          ok: true,
          config: cfg({ class: "workspace-root", reportPath: "../outside.json" }),
        }),
    });
    expect(await invalid.run(["--dry-run"])).toBe(2);
    expect(invalid.io.stderr()).toContain("web-tops.yaml /report/path:");
    const tracked = harness(project(), {
      exec: () => Promise.resolve({ code: 0, stdout: ".web-tops/report.json\n", stderr: "" }),
    });
    expect(await tracked.run(["--dry-run"])).toBe(2);
    expect(tracked.io.stderr()).toContain(
      "web-tops.yaml /report/path: report.path names .web-tops/report.json, a file git tracks",
    );
  });

  it("refuses workspace-root --join-tests in-process", async () => {
    const h = harness(project());
    expect(await h.run(["--join-tests", "tests", "--only", "tests"])).toBe(2);
    expect(h.io.stderr()).toContain(
      "workspace-root does not support --join-tests; run each member's gate",
    );
  });

  it("passes workspace-root --shard and --join to the conductor", async () => {
    const dir = project();
    const h = harness(dir);
    vi.mocked(discoverWorkspace).mockResolvedValue(discoveryFor(dir));
    vi.mocked(runWorkspaceGate).mockResolvedValue({
      report: fakeReport(),
      exitCode: 0,
      problems: [],
    });
    expect(await h.run(["--shard", "1/2"])).toBe(0);
    const first = vi.mocked(runWorkspaceGate).mock.calls[0];
    expect(first?.[0].options.shard).toEqual({ index: 1, count: 2 });
    expect(await h.run(["--join", "shards"])).toBe(0);
    const second = vi.mocked(runWorkspaceGate).mock.calls[1];
    expect(second?.[0].options.join).toBe("shards");
    expect(await h.run(["--join", "shards", "--only", "tests"])).toBe(0);
    const third = vi.mocked(runWorkspaceGate).mock.calls[2];
    expect(third?.[0].options).toMatchObject({ join: "shards", only: "tests" });
  });

  it("passes --changed to the conductor and refuses it on non-workspace classes", async () => {
    const dir = project();
    const h = harness(dir);
    vi.mocked(discoverWorkspace).mockResolvedValue(discoveryFor(dir));
    vi.mocked(runWorkspaceGate).mockResolvedValue({
      report: fakeReport(),
      exitCode: 0,
      problems: [],
    });
    expect(await h.run(["--changed"])).toBe(0);
    const first = vi.mocked(runWorkspaceGate).mock.calls[0];
    expect(first?.[0].options.changed).toBe(true);
    const lib = harness(project(), {
      loadConfig: () => Promise.resolve({ ok: true, config: cfg() }),
    });
    expect(await lib.run(["--changed"])).toBe(2);
    expect(lib.io.stderr()).toContain("--changed is only for workspace-root");
    const joinOnly = harness(project(), {
      loadConfig: () => Promise.resolve({ ok: true, config: cfg() }),
    });
    expect(await joinOnly.run(["--join", "shards", "--only", "tests"])).toBe(2);
    expect(joinOnly.io.stderr()).toContain("--join and --only cannot be used together");
    const only = harness(project(), {
      loadConfig: () => Promise.resolve({ ok: true, config: cfg() }),
    });
    expect(await only.run(["--dry-run", "--only", "tests"])).toBe(0);
    const join = harness(project(), {
      loadConfig: () => Promise.resolve({ ok: true, config: cfg() }),
    });
    expect(await join.run(["--dry-run", "--join", "shards"])).toBe(0);
  });

  it("allows an ordinary non-workspace run through the non-workspace refusal", async () => {
    const lib = harness(project(), {
      loadConfig: () => Promise.resolve({ ok: true, config: cfg() }),
    });
    expect(await lib.run(["--dry-run"])).toBe(0);
  });

  it("refuses a nested gate run with the named reason", async () => {
    const dir = project();
    const nested = harness(dir, { env: { WEBTOPS_GATE_ROOTS: realpathSync(dir) } });
    expect(await nested.run(["--changed"])).toBe(2);
    expect(nested.io.stderr()).toContain('refused "gate --changed": it was started by a gate run');
  });

  it("prints join structural problems with exit 2 and no stdout report", async () => {
    const dir = project();
    const h = harness(dir);
    vi.mocked(discoverWorkspace).mockResolvedValue(discoveryFor(dir));
    vi.mocked(runWorkspaceGate).mockResolvedValue({
      report: fakeReport(),
      exitCode: 2,
      problems: ["missing shard 2/2"],
    });
    expect(await h.run(["--join", "shards"])).toBe(2);
    expect(h.io.stderr()).toContain("webtops gate: missing shard 2/2");
    expect(h.io.stdout()).toBe("");
  });

  it("refuses unknown workspace-root --only and accepts known ids in-process", async () => {
    const unknown = harness(project());
    expect(await unknown.run(["--dry-run", "--only", "ghost"])).toBe(2);
    expect(unknown.io.stderr()).toContain(
      'unknown layer "ghost" (known: hygiene, tests, coverage, crap, mutation, build-output, laws)',
    );
    const dir = project();
    const known = harness(dir);
    vi.mocked(discoverWorkspace).mockResolvedValue(discoveryFor(dir));
    expect(await known.run(["--dry-run", "--only", "tests"])).toBe(0);
  });

  it.each([
    [["--join-tests"], "workspace-root does not support --join-tests; run each member's gate"],
    [
      ["--join-tests=tests", "--shard", "1/2"],
      "workspace-root does not support --join-tests; run each member's gate",
    ],
    [["--shard"], "--shard takes i/n"],
    [["--join"], "--join takes a directory"],
    [["--shard=bad"], "--shard takes i/n (positive integers), got bad"],
  ])("reports workspace-root raw parse failure %j in-process", async (argv, message) => {
    const h = harness(project());
    expect(await h.run(argv)).toBe(2);
    expect(h.io.stderr()).toContain(message);
  });

  it("keeps parser errors for --join-tests on a non-workspace or unreadable config", async () => {
    const lib = harness(project(), {
      loadConfig: () => Promise.resolve({ ok: true, config: cfg() }),
    });
    expect(await lib.run(["--join-tests"])).toBe(2);
    expect(lib.io.stderr()).toContain("--join-tests takes a directory");
    expect(lib.io.stderr()).not.toContain("workspace-root does not support");
    const broken = harness(project(), {
      loadConfig: () => Promise.resolve({ ok: false, errors: ["bad"] }),
    });
    expect(await broken.run(["--join-tests"])).toBe(2);
    expect(broken.io.stderr()).toContain("--join-tests takes a directory");
  });

  it("keeps parser errors for unrelated or non-workspace failures", async () => {
    const root = harness(project());
    expect(await root.run(["--nope"])).toBe(2);
    expect(root.io.stderr()).not.toContain("workspace-root does not support");
    expect(root.io.stderr()).toContain("--nope");
    const lib = harness(project(), {
      loadConfig: () => Promise.resolve({ ok: true, config: cfg() }),
    });
    expect(await lib.run(["--shard"])).toBe(2);
    expect(lib.io.stderr()).not.toContain("workspace-root does not support");
    expect(lib.io.stderr()).toContain("--shard");
    const broken = harness(project(), {
      loadConfig: () => Promise.resolve({ ok: false, errors: ["bad"] }),
    });
    expect(await broken.run(["--shard"])).toBe(2);
    expect(broken.io.stderr()).not.toContain("workspace-root does not support");
  });

  it("prints discovered workspace members in-process and writes nothing on dry-run", async () => {
    const dir = project();
    const h = harness(dir);
    vi.mocked(discoverWorkspace).mockResolvedValue(discoveryFor(dir));
    expect(await h.run(["--dry-run"])).toBe(0);
    expect(h.io.stdout()).toContain(
      "webtops gate  dry run: workspace-root members (nothing is executed and no report is written)",
    );
    expect(h.io.stdout()).toContain("  packages/a  ts-library  pkg-a\n");
    expect(existsSync(join(dir, ".web-tops/report.json"))).toBe(false);
  });

  it("prints a text workspace-root report in-process", async () => {
    const dir = project();
    const h = harness(dir);
    vi.mocked(discoverWorkspace).mockResolvedValue(discoveryFor(dir));
    vi.mocked(runWorkspaceGate).mockResolvedValue({
      report: fakeReport(),
      exitCode: 0,
      problems: [],
    });
    expect(await h.run([])).toBe(0);
    expect(h.io.stdout()).toBe("text report workspace-root\n");
    expect(discoverWorkspace).toHaveBeenCalledWith(dir, {
      exec: h.deps.exec,
      rootReportPath: join(dir, ".web-tops", "report.json"),
    });
  });

  it("prints a JSON workspace-root report in-process", async () => {
    const dir = project();
    const h = harness(dir);
    vi.mocked(discoverWorkspace).mockResolvedValue(discoveryFor(dir));
    vi.mocked(runWorkspaceGate).mockResolvedValue({
      report: fakeReport(),
      exitCode: 0,
      problems: [],
    });
    expect(await h.run(["--json"])).toBe(0);
    const report = parseReport(h.io.stdout());
    expect(report.class).toBe("workspace-root");
  });

  it("refuses discovered workspace members with problems in-process", async () => {
    const dir = project();
    const h = harness(dir);
    vi.mocked(discoverWorkspace).mockResolvedValue({
      ok: false,
      problems: ["packages/a: broken member"],
    });
    expect(await h.run(["--dry-run"])).toBe(2);
    expect(h.io.stderr()).toContain("packages/a: broken member");
  });

  it("refuses workspace-root baseline in-process from an aggregate report", async () => {
    const dir = project();
    mkdirSync(join(dir, ".web-tops"), { recursive: true });
    writeFileSync(join(dir, ".web-tops/report.json"), '{"class":"workspace-root"}\n');
    const result = await writeBaseline({
      cwd: dir,
      reportPath: ".web-tops/report.json",
      baselinePath: ".web-tops/baseline.json",
    });
    expect(result).toEqual({
      ok: false,
      reason: "workspace-root has no baseline; each member owns its baseline",
    });
    expect(existsSync(join(dir, ".web-tops/baseline.json"))).toBe(false);
    const io = { ...memoryIo(), cwd: dir, env: {} };
    expect(await runBaselineCli([], io)).toBe(2);
    expect(io.stderr()).toContain("workspace-root has no baseline; each member owns its baseline");
  });
});
