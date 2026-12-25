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
import { gateOf, metricsFor, usableMetrics } from "./rollup-metrics.ts";
import { rawFinding, worstVerdict } from "./rollup-model.ts";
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

function rootOf(dir: string, extra = "", enforce = "hard"): WorkspaceRoot {
  const text = `protocol: "${PROTOCOL}"\nversion: "1.0.0"\npackage: root-pkg\nclass: workspace-root\nenforce: ${enforce}\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n${extra}`;
  const parsed = parseConfig(text);
  if (!parsed.ok) throw new Error("fixture root config");
  return { dir, real: dir, config: parsed.value, package: "root-pkg", protocol: PROTOCOL };
}

const RUN = { root: ".", sha: "abc123", bun: "1.4.4", node: "24.15.0", tools: { vitest: "5.1.0" } };

function dirFor(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-rollup-"));
  made.push(dir);
  return dir;
}

function withoutMeta(report: RanReport, exitCode: 0 | 1): RanReport {
  const copy = { ...report, exit_code: exitCode };
  delete copy.passed;
  delete copy.package;
  return copy;
}

function withoutLayer(report: RanReport, id: string): RanReport {
  return { ...report, layers: report.layers.filter((layer) => layer.id !== id) };
}

function memberOf(
  dir: string,
  root: string,
  packageName: string,
  reportPath: string,
): WorkspaceMember {
  const text = `protocol: "${PROTOCOL}"\nversion: "1.0.0"\npackage: ${packageName}\nclass: ts-library\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: ${reportPath}\n`;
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
    expect(report.report_version).toBe("2.7.0");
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

  it("maps layer gates and aggregates tier, required, duration and artifacts", () => {
    const dir = dirFor();
    const root = rootOf(dir);
    const members = [
      memberOf(dir, "packages/a", "pkg-a", ".web-tops/report.json"),
      memberOf(dir, "packages/b", "pkg-b", ".web-tops/report.json"),
    ];
    const first = reportOf("pkg-a", true, (report) =>
      layerOf(
        layerOf(
          layerOf(
            layerOf(
              layerOf(
                layerOf(
                  layerOf(report, "hygiene", { tier: 0, required: false, duration_ms: 5 }),
                  "tests",
                  { tier: 1, required: false, duration_ms: 7 },
                ),
                "coverage",
                { tier: 2, required: false },
              ),
              "crap",
              { tier: 3, required: false },
            ),
            "mutation",
            { tier: 3, required: false },
          ),
          "build-output",
          { tier: 2, required: false },
        ),
        "laws",
        { tier: 1, required: false },
      ),
    );
    const second = reportOf("pkg-b", true, (report) =>
      layerOf(
        layerOf(
          layerOf(
            layerOf(
              layerOf(
                layerOf(
                  layerOf(report, "hygiene", { tier: 1, required: false, duration_ms: 9 }),
                  "tests",
                  { tier: 0, required: true },
                ),
                "coverage",
                { tier: 3, required: false },
              ),
              "crap",
              { tier: 2, required: false },
            ),
            "mutation",
            { tier: 0, required: false },
          ),
          "build-output",
          { tier: 1, required: false },
        ),
        "laws",
        { tier: 0, required: false },
      ),
    );
    const report = rollupWorkspace({
      root,
      members,
      reports: [first, second],
      options: OPTIONS,
      run: RUN,
    });
    const gates = {
      hygiene: 1,
      tests: 2,
      coverage: 3,
      crap: 4,
      mutation: 5,
      "build-output": 6,
      laws: "laws",
    } as const;
    for (const [id, gate] of Object.entries(gates)) {
      const layer = layerById(report, id);
      expect(layer.gate).toBe(gate);
      expect(layer.artifacts).toEqual([]);
    }
    expect(gateOf("custom")).toBe("laws");
    expect(layerById(report, "hygiene").tier).toBe(1);
    expect(layerById(report, "tests").tier).toBe(1);
    expect(layerById(report, "coverage").tier).toBe(3);
    expect(layerById(report, "crap").tier).toBe(3);
    expect(layerById(report, "mutation").tier).toBe(3);
    expect(layerById(report, "build-output").tier).toBe(2);
    expect(layerById(report, "laws").tier).toBe(1);
    expect(layerById(report, "tests").required).toBe(true);
    expect(layerById(report, "hygiene").required).toBe(false);
    expect(layerById(report, "hygiene").duration_ms).toBe(14);
    expect(layerById(report, "tests").duration_ms).toBe(7);
    expect(layerById(report, "coverage").duration_ms).toBe(0);
  });

  it("aggregates skip and not-run reasons uniquely and ignores missing reasons", () => {
    const dir = dirFor();
    const root = rootOf(dir);
    const members = ["a", "b", "c", "d"].map((name) =>
      memberOf(dir, `packages/${name}`, `pkg-${name}`, ".web-tops/report.json"),
    );
    const reports = [
      reportOf("pkg-a", true, (report) =>
        layerOf(layerOf(report, "tests", { verdict: "skip", reason: "same" }), "coverage", {
          verdict: "not-run",
          reason: "not-run here",
        }),
      ),
      reportOf("pkg-b", true, (report) =>
        layerOf(report, "tests", { verdict: "skip", reason: "same" }),
      ),
      reportOf("pkg-c", true, (report) =>
        layerOf(report, "tests", { verdict: "skip", reason: "other" }),
      ),
      reportOf("pkg-d", true, (report) =>
        layerOf(layerOf(report, "tests", { verdict: "skip" }), "coverage", {
          verdict: "not-run",
        }),
      ),
    ];
    const report = rollupWorkspace({ root, members, reports, options: OPTIONS, run: RUN });
    const tests = layerById(report, "tests");
    const coverage = layerById(report, "coverage");
    expect(tests.verdict).toBe("skip");
    expect(tests.reason).toBe("same; other");
    expect(coverage.verdict).toBe("not-run");
    expect(coverage.reason).toBe("not-run here");
    expect("reason" in layerById(report, "hygiene")).toBe(false);
    const first = firstMember(report);
    expect(first.layers.find((layer) => layer.id === "tests")?.reason).toBe("same");
    expect("reason" in (first.layers.find((layer) => layer.id === "hygiene") ?? {})).toBe(false);
    const only = rollupWorkspace({
      root,
      members: members.slice(0, 1),
      reports: [reportOf("pkg-a", true, (it) => layerOf(it, "tests", { verdict: "skip" }))],
      options: OPTIONS,
      run: RUN,
    });
    expect(layerById(only, "tests").reason).toBe("all members skip this layer");
  });

  it("aggregates findings with every optional field and all layer metrics", () => {
    const dir = dirFor();
    const root = rootOf(dir);
    const members = [
      memberOf(dir, "packages/a", "pkg-a", ".web-tops/report.json"),
      memberOf(dir, "packages/b", "pkg-b", ".web-tops/report.json"),
    ];
    const full = finding({
      tool: "stryker",
      rule: "mutation/survivor",
      verdict: "fail",
      message: "survived",
      file: "src/x.ts",
      line: 4,
      law: "W-01",
      required: true,
      ack: { source: "ledger", reason: "accepted" },
      survivor: {
        file: "src/x.ts",
        function: "f",
        mutator: "StringLiteral",
        original: '"a"',
        replacement: '""',
        occurrence: 1,
      },
    });
    const plain = finding({
      tool: "eslint",
      rule: "no-console",
      verdict: "fail",
      message: "plain",
    });
    const law = finding({
      tool: "webtops",
      rule: "law/W-01",
      verdict: "pass",
      message: "law ok",
      file: "src/law.ts",
      line: 3,
      law: "W-01",
      required: true,
    });
    const reports = [
      reportOf("pkg-a", true, (report) =>
        layerOf(
          layerOf(
            layerOf(
              layerOf(
                layerOf(layerOf(report, "hygiene", { findings: [full, plain] }), "laws", {
                  findings: [law],
                }),
                "coverage",
                { metrics: { coverage: [{ file: "src/a.ts", lines_found: 2, lines_hit: 1 }] } },
              ),
              "crap",
              {
                metrics: {
                  crap: [
                    {
                      file: "src/a.ts",
                      name: "f",
                      line: 1,
                      complexity: 2,
                      coverage: 1,
                      crap: 2,
                    },
                  ],
                },
              },
            ),
            "mutation",
            {
              metrics: {
                mutation: {
                  killed: 1,
                  timeout: 2,
                  survived: 3,
                  no_coverage: 4,
                  runtime_error: 5,
                  compile_error: 6,
                  ignored: 7,
                },
              },
            },
          ),
          "build-output",
          { metrics: { pages: [{ route: "/", bytes: 10 }] } },
        ),
      ),
      reportOf("pkg-b", false, (report) =>
        layerOf(
          layerOf(report, "mutation", {
            metrics: {
              mutation: {
                killed: 10,
                timeout: 20,
                survived: 30,
                no_coverage: 40,
                runtime_error: 50,
                compile_error: 60,
                ignored: 70,
              },
            },
          }),
          "build-output",
          { metrics: { pages: [{ route: "/b", bytes: 20 }] } },
        ),
      ),
    ];
    const report = rollupWorkspace({ root, members, reports, options: OPTIONS, run: RUN });
    const hygiene = layerById(report, "hygiene");
    const foundFull = hygiene.findings.find((one) => one.rule === "mutation/survivor");
    expect(foundFull).toMatchObject({
      tool: "stryker",
      verdict: "fail",
      message: "survived",
      file: "packages/a/src/x.ts",
      line: 4,
      law: "W-01",
      required: true,
      ack: { source: "ledger", reason: "accepted" },
      survivor: {
        file: "src/x.ts",
        function: "f",
        mutator: "StringLiteral",
        original: '"a"',
        replacement: '""',
        occurrence: 1,
      },
    });
    const foundPlain = hygiene.findings.find((one) => one.rule === "no-console");
    expect(foundPlain).toMatchObject({ file: null, line: null, law: null });
    if (foundPlain !== undefined) {
      expect("required" in foundPlain).toBe(false);
      expect("ack" in foundPlain).toBe(false);
      expect("survivor" in foundPlain).toBe(false);
    }
    expect(hygiene.metrics.findings).toEqual([
      { rule: "mutation/survivor", file: "packages/a/src/x.ts", count: 1 },
    ]);
    expect(layerById(report, "laws").metrics.findings).toEqual([
      { rule: "law/W-01", file: "packages/a/src/law.ts", count: 1 },
    ]);
    expect(report.laws).toEqual({
      class: "workspace-root",
      of: 1,
      judged: 1,
      refused: 0,
      not_evaluated: 0,
    });
    expect(layerById(report, "coverage").metrics.coverage).toEqual([
      { file: "packages/a/src/a.ts", lines_found: 2, lines_hit: 1 },
    ]);
    expect(layerById(report, "crap").metrics.crap).toEqual([
      {
        file: "packages/a/src/a.ts",
        name: "f",
        line: 1,
        complexity: 2,
        coverage: 1,
        crap: 2,
      },
    ]);
    expect(layerById(report, "mutation").metrics.mutation).toEqual({
      killed: 11,
      timeout: 22,
      survived: 33,
      no_coverage: 44,
      runtime_error: 55,
      compile_error: 66,
      ignored: 77,
    });
    expect(layerById(report, "build-output").metrics.pages).toEqual([
      { route: "packages/a/", bytes: 10 },
      { route: "packages/b/b", bytes: 20 },
    ]);
  });

  it("omits empty layer metrics and defaults unknown metric builders", () => {
    const dir = dirFor();
    const root = rootOf(dir);
    const member = memberOf(dir, "packages/a", "pkg-a", ".web-tops/report.json");
    const reports = [reportOf("pkg-a", true, (report) => report)];
    const report = rollupWorkspace({
      root,
      members: [member],
      reports,
      options: OPTIONS,
      run: RUN,
    });
    for (const id of ["hygiene", "tests", "coverage", "crap", "mutation", "build-output", "laws"]) {
      expect(layerById(report, id).metrics).toEqual({});
    }
    expect(metricsFor("custom", [], [])).toEqual({});
    expect(usableMetrics("hygiene")).toBe(true);
    expect(usableMetrics("laws")).toBe(true);
    expect(usableMetrics("coverage")).toBe(false);
  });

  it("orders verdicts worst first and defaults to skip", () => {
    expect(worstVerdict([])).toBe("skip");
    expect(worstVerdict(["skip"])).toBe("skip");
    expect(worstVerdict(["pass", "pass"])).toBe("pass");
    expect(worstVerdict(["skip", "pass"])).toBe("pass");
    expect(worstVerdict(["pass", "vacuous"])).toBe("vacuous");
    expect(worstVerdict(["vacuous", "not-evaluated"])).toBe("not-evaluated");
    expect(worstVerdict(["not-evaluated", "not-run"])).toBe("not-run");
    expect(worstVerdict(["not-run", "ack-missing"])).toBe("ack-missing");
    expect(worstVerdict(["ack-missing", "refuse"])).toBe("refuse");
    expect(worstVerdict(["refuse", "fail"])).toBe("fail");
    expect(worstVerdict(["fail", "pass"])).toBe("fail");
  });

  it("falls back to the member package and exit code when report metadata is missing", () => {
    const dir = dirFor();
    const root = rootOf(dir);
    const member = memberOf(dir, "packages/a", "member-pkg", ".web-tops/report.json");
    for (const one of [
      { exitCode: 0 as const, passed: true },
      { exitCode: 1 as const, passed: false },
    ]) {
      const reports = [
        withoutMeta(
          reportOf("report-pkg", one.passed, (report) => report),
          one.exitCode,
        ),
      ];
      const report = rollupWorkspace({
        root,
        members: [member],
        reports,
        options: OPTIONS,
        run: RUN,
      });
      const summary = firstMember(report);
      expect(summary.package).toBe("member-pkg");
      expect(summary.passed).toBe(one.passed);
      expect(summary.exit_code).toBe(one.exitCode);
    }
  });

  it("rolls up an empty workspace with default base and no members block", () => {
    const dir = dirFor();
    const root = rootOf(dir);
    const empty = rollupWorkspace({
      root,
      members: [],
      reports: [],
      options: OPTIONS,
      run: RUN,
    });
    expect(empty.members).toBeUndefined();
    expect("members" in empty).toBe(false);
    expect(empty.base).toBe("origin/main");
    expect(empty.crap_scope).toBe("diff");
    expect("laws" in empty).toBe(false);
    expect(empty.passed).toBe(true);
    expect(empty.exit_code).toBe(0);
    expect(empty.counts).toEqual({
      in_range: 0,
      ran: 0,
      failed: 0,
      not_evaluated: 0,
      required_not_evaluated: 0,
    });
    expect(layerById(empty, "tests").verdict).toBe("skip");
    expect(layerById(empty, "tests").tier).toBe(0);
    expect(layerById(empty, "tests").reason).toBe("all members skip this layer");
    expect(layerById(empty, "tests").artifacts).toEqual([]);
  });

  it("prefers an explicit base and copies only, keep-going and run metadata", () => {
    const dir = dirFor();
    const root = rootOf(dir, "gates:\n  mutation:\n    base: origin/config\n");
    const member = memberOf(dir, "packages/a", "pkg-a", ".web-tops/report.json");
    const pass = reportOf("pkg-a", true, (report) => report);
    const configured = rollupWorkspace({
      root,
      members: [member],
      reports: [pass],
      options: OPTIONS,
      run: RUN,
    });
    expect(configured.base).toBe("origin/config");
    expect(configured.only).toBeNull();
    expect(configured.keep_going).toBe(false);
    expect(configured.subject).toEqual({ package: "root-pkg", root: "." });
    expect(configured.run).toEqual({
      sha: "abc123",
      bun: "1.4.4",
      node: "24.15.0",
      tools: { vitest: "5.1.0" },
      seed: null,
    });
    const cli = rollupWorkspace({
      root,
      members: [member],
      reports: [pass],
      options: { ...OPTIONS, base: "origin/cli", only: "tests", keepGoing: true },
      run: RUN,
    });
    expect(cli.base).toBe("origin/cli");
    expect(cli.only).toBe("tests");
    expect(cli.keep_going).toBe(true);
  });

  it("fails on input problems and exits zero on an advisory failure", () => {
    const dir = dirFor();
    const root = rootOf(dir);
    const advisory = rootOf(dir, "", "advisory");
    const member = memberOf(dir, "packages/a", "pkg-a", ".web-tops/report.json");
    const pass = reportOf("pkg-a", true, (report) => report);
    const problems = [{ path: "/workspace", message: "member broken" }];
    const hard = rollupWorkspace({
      root,
      members: [member],
      reports: [pass],
      options: OPTIONS,
      run: RUN,
      problems,
    });
    expect(hard.problems).toEqual(problems);
    expect(hard.passed).toBe(false);
    expect(hard.exit_code).toBe(1);
    const soft = rollupWorkspace({
      root: advisory,
      members: [member],
      reports: [pass],
      options: OPTIONS,
      run: RUN,
      problems,
    });
    expect(soft.enforce).toBe("advisory");
    expect(soft.enforced).toBe(false);
    expect(soft.passed).toBe(false);
    expect(soft.exit_code).toBe(0);
  });

  it("fails when one member fails even though every aggregate layer passes", () => {
    const dir = dirFor();
    const root = rootOf(dir);
    const members = [
      memberOf(dir, "packages/a", "pkg-a", ".web-tops/report.json"),
      memberOf(dir, "packages/b", "pkg-b", ".web-tops/report.json"),
    ];
    const reports = [
      reportOf("pkg-a", true, (report) => report),
      reportOf("pkg-b", false, (report) => report),
    ];
    const report = rollupWorkspace({ root, members, reports, options: OPTIONS, run: RUN });
    expect(memberList(report).map((one) => one.passed)).toEqual([true, false]);
    expect(layerById(report, "tests").verdict).toBe("pass");
    expect(report.passed).toBe(false);
    expect(report.exit_code).toBe(1);
  });

  it("counts skip, not-run and required not-evaluated layers", () => {
    const dir = dirFor();
    const root = rootOf(dir);
    const member = memberOf(dir, "packages/a", "pkg-a", ".web-tops/report.json");
    const report = rollupWorkspace({
      root,
      members: [member],
      reports: [
        reportOf("pkg-a", true, (it) =>
          layerOf(
            layerOf(
              layerOf(
                layerOf(it, "tests", { verdict: "skip", reason: "class does not map" }),
                "coverage",
                { verdict: "not-run", reason: "not in range" },
              ),
              "crap",
              { verdict: "not-evaluated", required: false },
            ),
            "mutation",
            { verdict: "not-evaluated", required: true },
          ),
        ),
      ],
      options: OPTIONS,
      run: RUN,
    });
    expect(report.counts).toEqual({
      in_range: 6,
      ran: 5,
      failed: 2,
      not_evaluated: 2,
      required_not_evaluated: 1,
    });
    expect(report.passed).toBe(false);
    expect(report.exit_code).toBe(1);
    expect(layerById(report, "tests").reason).toBe("class does not map");
  });

  it("drops reports without a matching member and layers a member lacks", () => {
    const dir = dirFor();
    const root = rootOf(dir);
    const members = [
      memberOf(dir, "packages/a", "pkg-a", ".web-tops/report.json"),
      memberOf(dir, "packages/b", "pkg-b", ".web-tops/report.json"),
    ];
    const reports = [
      withoutLayer(
        reportOf("pkg-a", true, (report) => report),
        "tests",
      ),
    ];
    const report = rollupWorkspace({ root, members, reports, options: OPTIONS, run: RUN });
    expect(memberList(report)).toHaveLength(1);
    expect(layerById(report, "tests").verdict).toBe("skip");
    expect(layerById(report, "hygiene").verdict).toBe("pass");
  });

  it("omits absent optional finding fields in the raw finding", () => {
    const dir = dirFor();
    const member = memberOf(dir, "packages/a", "pkg-a", ".web-tops/report.json");
    const plain = finding({
      tool: "eslint",
      rule: "no-console",
      verdict: "fail",
      message: "plain",
    });
    const raw = rawFinding(member, plain);
    expect("ack" in raw).toBe(false);
    expect("survivor" in raw).toBe(false);
  });

  it("uses all only when every member report is all", () => {
    const dir = dirFor();
    const root = rootOf(dir);
    const members = [
      memberOf(dir, "packages/a", "pkg-a", ".web-tops/report.json"),
      memberOf(dir, "packages/b", "pkg-b", ".web-tops/report.json"),
    ];
    const reports = [
      reportOf("pkg-a", true, (report) => report, "all"),
      reportOf("pkg-b", true, (report) => report, "diff"),
    ];
    const report = rollupWorkspace({ root, members, reports, options: OPTIONS, run: RUN });
    expect(report.crap_scope).toBe("diff");
  });
});
