import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { validateReport } from "../config/report.ts";
import type { Finding, LayerReport, MemberSummary } from "../config/report.ts";
import { parseConfig } from "../config/validate.ts";
import { toGateConfig } from "../gate/adapter.ts";
import type { RanReport } from "../gate/runner.ts";
import type { GateOptions } from "../gate/types.ts";
import { buildReport } from "../config/test-support-report.ts";
import { completeFindings, type RawFinding } from "../report/findings.ts";
import { rollupWorkspace } from "./rollup.ts";
import type { WorkspaceMember, WorkspaceRoot } from "./types.ts";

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

function rootOf(dir: string): WorkspaceRoot {
  const text = `protocol: "0.5.0"\nversion: "1.0.0"\npackage: root-pkg\nclass: workspace-root\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n`;
  const parsed = parseConfig(text);
  if (!parsed.ok) throw new Error("fixture root config");
  return { dir, real: dir, config: parsed.value, package: "root-pkg", protocol: "0.5.0" };
}

function memberOf(
  dir: string,
  root: string,
  packageName: string,
  reportPath: string,
): WorkspaceMember {
  const text = `protocol: "0.5.0"\nversion: "1.0.0"\npackage: ${packageName}\nclass: ts-library\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: ${reportPath}\n`;
  const parsed = parseConfig(text);
  if (!parsed.ok) throw new Error("fixture member config");
  const gateConfig = toGateConfig(parsed.value, { dependsOnAstro: false });
  return {
    root,
    dir: join(dir, root),
    real: join(dir, root),
    package: packageName,
    config: parsed.value,
    gateConfig,
    reportPath: join(dir, root, reportPath),
    reportPathRelative: `${root}/${reportPath}`,
  };
}

function finding(raw: RawFinding): Finding {
  const found = completeFindings([raw], () => undefined)[0];
  if (found === undefined) throw new Error("no finding");
  return found;
}

function layerOf(report: RanReport, id: string, patch: Partial<LayerReport>): RanReport {
  return {
    ...report,
    layers: report.layers.map((layer) => (layer.id === id ? { ...layer, ...patch } : layer)),
  };
}

function reportOf(
  packageName: string,
  passed: boolean,
  extraLayers: (report: RanReport) => RanReport,
  scope: "all" | "diff" = "diff",
): RanReport {
  const base: RanReport = {
    ...buildReport(),
    package: packageName,
    passed,
    exit_code: passed ? 0 : 1,
    crap_scope: scope,
  };
  return extraLayers(base);
}

function fixtureReports(): readonly RanReport[] {
  const first = reportOf("pkg-a", true, (report) =>
    layerOf(
      layerOf(
        layerOf(report, "hygiene", {
          findings: [
            finding({
              tool: "eslint",
              rule: "no-console",
              verdict: "fail",
              message: "same",
              file: "src/a.ts",
              line: 1,
            }),
          ],
          metrics: {
            findings: [{ rule: "no-console", file: "packages/a/src/a.ts", count: 1 }],
          },
        }),
        "coverage",
        { metrics: { coverage: [{ file: "src/a.ts", lines_found: 2, lines_hit: 2 }] } },
      ),
      "mutation",
      {
        metrics: {
          mutation: {
            killed: 2,
            timeout: 0,
            survived: 0,
            no_coverage: 0,
            runtime_error: 0,
            compile_error: 1,
            ignored: 0,
          },
        },
      },
    ),
  );
  const hygieneFinding = finding({
    tool: "eslint",
    rule: "no-console",
    verdict: "fail",
    message: "same",
    file: "src/a.ts",
    line: 1,
  });
  const second = reportOf("pkg-b", false, (report) =>
    layerOf(layerOf(report, "tests", { verdict: "fail" }), "hygiene", {
      verdict: "fail",
      findings: [hygieneFinding],
      metrics: { findings: [{ rule: "no-console", file: "packages/b/src/a.ts", count: 1 }] },
    }),
  );
  return [first, second];
}

function layerById(report: RanReport, id: string): LayerReport {
  const layer = report.layers.find((one) => one.id === id);
  if (layer === undefined) throw new Error(`missing layer ${id}`);
  return layer;
}

function memberList(report: RanReport): readonly MemberSummary[] {
  if (report.members === undefined) throw new Error("no members");
  return report.members;
}

function firstMember(report: RanReport): MemberSummary {
  const member = memberList(report)[0];
  if (member === undefined) throw new Error("no member");
  return member;
}

describe("G2a-3b workspace rollup", () => {
  it("aggregates worst verdicts, prefixed findings and fingerprints, merged metrics and members", () => {
    const dir = mkdtempSync(join(tmpdir(), "wt-rollup-"));
    made.push(dir);
    const root = rootOf(dir);
    const members = [
      memberOf(dir, "packages/a", "pkg-a", ".web-tops/report.json"),
      memberOf(dir, "packages/b", "pkg-b", ".web-tops/report.json"),
    ];
    const report = rollupWorkspace({
      root,
      members,
      reports: fixtureReports(),
      options: OPTIONS,
      run: { root: ".", sha: null, bun: null, node: null, tools: {} },
    });
    expect(report.report_version).toBe("2.6.0");
    expect(report.class).toBe("workspace-root");
    expect(memberList(report).map((one) => one.root)).toEqual(["packages/a", "packages/b"]);
    expect(memberList(report).map((one) => one.passed)).toEqual([true, false]);
    expect(firstMember(report).report_path).toBe("packages/a/.web-tops/report.json");
    expect(layerById(report, "tests").verdict).toBe("fail");
    const hygiene = layerById(report, "hygiene");
    expect(hygiene.verdict).toBe("fail");
    expect(hygiene.findings.map((one) => one.file)).toEqual([
      "packages/a/src/a.ts",
      "packages/b/src/a.ts",
    ]);
    expect(new Set(hygiene.findings.map((one) => one.fingerprint)).size).toBe(2);
    expect(hygiene.metrics.findings).toEqual([
      { rule: "no-console", file: "packages/a/src/a.ts", count: 1 },
      { rule: "no-console", file: "packages/b/src/a.ts", count: 1 },
    ]);
    expect(layerById(report, "coverage").metrics.coverage).toEqual([
      { file: "packages/a/src/a.ts", lines_found: 2, lines_hit: 2 },
    ]);
    expect(layerById(report, "mutation").metrics.mutation).toMatchObject({
      killed: 2,
      compile_error: 1,
    });
    expect(report.passed).toBe(false);
    expect(report.exit_code).toBe(1);
    expect(validateReport(report).ok).toBe(true);
  });

  it("passes only when every member passes and no aggregate layer ends the run", () => {
    const dir = mkdtempSync(join(tmpdir(), "wt-rollup-"));
    made.push(dir);
    const root = rootOf(dir);
    const members = [
      memberOf(dir, "packages/a", "pkg-a", ".web-tops/report.json"),
      memberOf(dir, "packages/b", "pkg-b", ".web-tops/report.json"),
    ];
    const reports = [
      reportOf("pkg-a", true, (report) => report, "all"),
      reportOf("pkg-b", true, (report) => report, "all"),
    ];
    const report = rollupWorkspace({
      root,
      members,
      reports,
      options: OPTIONS,
      run: { root: ".", sha: null, bun: null, node: null, tools: {} },
    });
    expect(report.passed).toBe(true);
    expect(report.exit_code).toBe(0);
    expect(report.crap_scope).toBe("all");
    expect(validateReport(report).ok).toBe(true);
  });

  it("marks passed false when a member fails even if aggregate layers pass", () => {
    const dir = mkdtempSync(join(tmpdir(), "wt-rollup-"));
    made.push(dir);
    const root = rootOf(dir);
    const members = [memberOf(dir, "packages/a", "pkg-a", ".web-tops/report.json")];
    const reports = [reportOf("pkg-a", false, (report) => report)];
    const report = rollupWorkspace({
      root,
      members,
      reports,
      options: OPTIONS,
      run: { root: ".", sha: null, bun: null, node: null, tools: {} },
    });
    expect(report.passed).toBe(false);
    expect(report.exit_code).toBe(1);
  });
});
