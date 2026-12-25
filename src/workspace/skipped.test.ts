import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { validateReport, type LayerReport } from "../config/report.ts";
import { parseConfig } from "../config/validate.ts";
import { toGateConfig } from "../gate/adapter.ts";
import { contextOf, type RanReport } from "../gate/runner.ts";
import type { GateOptions } from "../gate/types.ts";
import { buildReport } from "../config/test-support-report.ts";
import { rollupWorkspace } from "./rollup.ts";
import type { WorkspaceMember, WorkspaceRoot } from "./types.ts";
import { PROTOCOL } from "../config/protocol.ts";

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

const RUN = { root: ".", sha: "a".repeat(40), bun: "1.4.4", node: "24.15.0", tools: {} };

function dirFor(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-skip-"));
  made.push(dir);
  return dir;
}

function rootOf(dir: string): WorkspaceRoot {
  const parsed = parseConfig(
    `protocol: "${PROTOCOL}"\nversion: "1.0.0"\npackage: root-pkg\nclass: workspace-root\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n`,
  );
  if (!parsed.ok) throw new Error("fixture root config");
  return { dir, real: dir, config: parsed.value, package: "root-pkg", protocol: PROTOCOL };
}

function memberOf(dir: string, root: string, packageName: string): WorkspaceMember {
  const parsed = parseConfig(
    `protocol: "${PROTOCOL}"\nversion: "1.0.0"\npackage: ${packageName}\nclass: ts-library\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n`,
  );
  if (!parsed.ok) throw new Error("fixture member config");
  return {
    root,
    dir: join(dir, root),
    real: join(dir, root),
    package: packageName,
    config: parsed.value,
    gateConfig: toGateConfig(parsed.value, { dependsOnAstro: false }),
    reportPath: join(dir, root, ".web-tops", "report.json"),
    reportPathRelative: `${root}/.web-tops/report.json`,
  };
}

function skipped(packageName: string): RanReport {
  const base = buildReport();
  const layers = base.layers.map((layer): LayerReport => ({
    ...layer,
    verdict: "skip",
    reason: "no files changed since origin/main",
  }));
  return {
    ...base,
    package: packageName,
    layers,
    counts: { in_range: 0, ran: 0, failed: 0, not_evaluated: 0, required_not_evaluated: 0 },
    passed: true,
    exit_code: 0,
    skipped: true,
    skip_reason: "no files changed since origin/main",
  };
}

function reportWith(
  packageName: string,
  id: "tests" | "laws",
  verdict: "fail" | "not-evaluated",
): RanReport {
  const base = buildReport({ [id]: verdict });
  const layers = base.layers.map((layer) =>
    layer.id === id ? { ...layer, verdict, reason: `${verdict} in the test` } : layer,
  );
  return {
    ...base,
    package: packageName,
    layers,
    passed: false,
    exit_code: 1,
  };
}

function rolled(reports: readonly RanReport[]) {
  const dir = dirFor();
  return rollupWorkspace({
    root: rootOf(dir),
    members: [memberOf(dir, "packages/a", "pkg-a"), memberOf(dir, "packages/b", "pkg-b")],
    reports,
    options: OPTIONS,
    run: RUN,
  });
}

function layerOf(report: RanReport, id: string): LayerReport {
  const layer = report.layers.find((one) => one.id === id);
  if (layer === undefined) throw new Error(`missing layer ${id}`);
  return layer;
}

describe("G2a skipped members never mask failures or not-evaluated layers", () => {
  it("keeps a skipped member summary truthful and does not mask a failed member", () => {
    const report = rolled([skipped("pkg-a"), reportWith("pkg-b", "tests", "fail")]);
    expect(validateReport(report)).toMatchObject({ ok: true });
    expect(report.passed).toBe(false);
    expect(report.exit_code).toBe(1);
    expect(layerOf(report, "tests").verdict).toBe("fail");
    expect(report.members?.[0]).toMatchObject({
      skipped: true,
      skip_reason: "no files changed since origin/main",
      passed: true,
      exit_code: 0,
    });
    expect(report.members?.[1]).toMatchObject({ passed: false, exit_code: 1 });
  });

  it("does not mask a required not-evaluated member", () => {
    const report = rolled([skipped("pkg-a"), reportWith("pkg-b", "laws", "not-evaluated")]);
    expect(validateReport(report)).toMatchObject({ ok: true });
    expect(report.passed).toBe(false);
    expect(report.exit_code).toBe(1);
    expect(layerOf(report, "laws").verdict).toBe("not-evaluated");
    expect(layerOf(report, "laws").required).toBe(true);
  });

  it("passes when every member is explicitly skipped", () => {
    const report = rolled([skipped("pkg-a"), skipped("pkg-b")]);
    expect(validateReport(report)).toMatchObject({ ok: true });
    expect(report.passed).toBe(true);
    expect(report.members?.every((member) => member.skipped === true)).toBe(true);
    expect(report.layers.every((layer) => layer.verdict === "skip")).toBe(true);
  });
});

describe("G2a workspace install context handoff and invalid profile", () => {
  it("hands workspaceInstall to every layer context only when supplied", () => {
    const dir = dirFor();
    const member = memberOf(dir, "packages/a", "pkg-a");
    const input = {
      layers: [],
      config: member.gateConfig,
      options: OPTIONS,
      cwd: dir,
      env: {},
      exec: () => Promise.reject(new Error("unused")),
      outDir: join(dir, ".web-tops", "out"),
      now: () => 0,
    };
    const workspaceInstall = { installPath: "/tmp/root-install.json", lockfileTracked: true };
    const supplied = contextOf({ ...input, workspaceInstall }, "origin/main", new Map());
    expect(supplied.workspaceInstall).toEqual(workspaceInstall);
    const absent = contextOf(input, "origin/main", new Map());
    expect("workspaceInstall" in absent).toBe(false);
  });

  it("refuses a config whose class has no launch profile by name", () => {
    const parsed = parseConfig(
      `protocol: "${PROTOCOL}"\nversion: "1.0.0"\npackage: pkg\nclass: ts-library\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n`,
    );
    if (!parsed.ok) throw new Error("fixture config");
    expect(() =>
      toGateConfig({ ...parsed.value, class: "config-only" }, { dependsOnAstro: false }),
    ).toThrow("class config-only has no launch profile");
  });
});
