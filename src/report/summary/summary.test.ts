import { describe, expect, it } from "vitest";
import { buildReport } from "../../config/test-support-report.ts";
import { renderReport } from "../render.ts";
import type { Finding, Report } from "../types.ts";
import { renderSummary } from "./index.ts";

function finding(overrides: Partial<Finding>): Finding {
  return {
    tool: "eslint",
    rule: "no-explicit-any",
    law: "W-01",
    verdict: "refuse",
    message: "unexpected any",
    file: "src/a.ts",
    line: 10,
    fingerprint: "fp1:0123456789abcdef",
    ...overrides,
  };
}

function reportWithFindings(findings: readonly Finding[], extra: Partial<Report> = {}): Report {
  const base = buildReport({ hygiene: "refuse" });
  const [first, ...rest] = base.layers;
  if (first === undefined) throw new Error("expected first layer");
  return {
    ...base,
    exit_code: 1,
    layers: [{ ...first, findings }, ...rest],
    ...extra,
  };
}

function memberEntry(overrides: Partial<NonNullable<Report["members"]>[number]>) {
  const base = buildReport();
  return {
    package: "pkg-a",
    root: "packages/a",
    class: "ts-library" as const,
    enforce: "hard" as const,
    enforced: true,
    passed: true,
    exit_code: 0 as const,
    counts: base.counts,
    layers: base.layers.map((layer) => ({
      id: layer.id,
      gate: layer.gate,
      tier: layer.tier,
      verdict: layer.verdict,
      required: layer.required,
    })),
    report_path: "packages/a/.web-tops/report.json",
    ...overrides,
  };
}

describe("renderSummary", () => {
  it("renders a passing single-package summary verbatim with no undefined sections", () => {
    const report = buildReport();
    const out = renderSummary(report);
    expect(renderReport(report, "summary")).toBe(out);
    expect(out).toBe(
      [
        "## Web-TOPS Gate — PASS",
        "",
        `Package: \`fixture\` · Class: \`ts-library\` · Protocol: \`${report.protocol}\` · Enforce: \`hard\` · Layers: 7 in range, 7 ran, 0 failed, 0 not-evaluated`,
        "",
        "| Layer | Gate | Verdict | Required | Findings |",
        "| --- | --- | --- | --- | --- |",
        "| hygiene | 1 | pass | yes | 0 |",
        "| tests | 2 | pass | yes | 0 |",
        "| coverage | 3 | pass | yes | 0 |",
        "| crap | 4 | pass | yes | 0 |",
        "| mutation | 5 | pass | yes | 0 |",
        "| build-output | 6 | pass | yes | 0 |",
        "| laws | laws | pass | yes | 0 |",
        "",
      ].join("\n"),
    );
  });

  it("shows exit code, unenforced advisory notice, optional layer 'no', and laws N of M judged", () => {
    const base = buildReport({ tests: "fail" });
    const [first, ...rest] = base.layers;
    if (first === undefined) throw new Error("expected layer");
    const report: Report = {
      ...base,
      exit_code: 1,
      enforce: "advisory",
      enforced: false,
      layers: [{ ...first, required: false }, ...rest],
      laws: { class: "ts-library", of: 22, judged: 21, refused: 1, not_evaluated: 1 },
    };
    const out = renderSummary(report);
    expect(out).toContain("## Web-TOPS Gate — FAIL (exit 1) (not enforced: advisory)\n\n");
    expect(out).toContain("\n\nLaws: **21 of 22 judged** (ts-library)\n\n");
    expect(out).toContain("| hygiene | 1 | pass | no | 0 |");
    expect(renderSummary(buildReport({ tests: "fail" }))).toContain("## Web-TOPS Gate — FAIL\n\n");
  });

  it("sorts findings deterministically, escapes pipes/newlines/CR, trims, scrubs paths, and validates line numbers", () => {
    const report = reportWithFindings([
      finding({
        verdict: "not-evaluated",
        required: false,
        law: "W-12",
        file: "src/a.ts",
        line: 1,
        message: "  warn note  ",
      }),
      finding({
        verdict: "fail",
        law: "W-09",
        file: "src/b.ts",
        line: 5,
        message: "tie-break z",
      }),
      finding({
        verdict: "fail",
        law: "W-04",
        file: "src/b.ts",
        line: 5,
        message: "tie-break a",
      }),
      finding({
        verdict: "fail",
        law: "W-02",
        file: "src/b.ts",
        line: 1.5,
        message: "bad | pipe\nline two\rline three\r\n/Users/dev/secret/x.ts",
      }),
      finding({
        verdict: "refuse",
        law: "W-01",
        file: "/Users/dev/abs.ts",
        line: 0,
        message: "abs file",
      }),
      finding({
        verdict: "fail",
        law: "W-03",
        file: "src/b.ts",
        line: 0,
        message: "zero line",
      }),
      finding({
        verdict: "fail",
        law: "W-05",
        file: "src/c.ts",
        line: null,
        message: "no line",
      }),
      finding({ verdict: "pass", file: "src/ok.ts", message: "ignored" }),
    ]);
    const out = renderSummary(report);
    const expectedBlock = [
      "### Findings",
      "",
      "| Verdict | Rule / Law | Location | Message |",
      "| --- | --- | --- | --- |",
      "| refuse | W-01 | - | abs file |",
      "| fail | W-02 | src/b.ts | bad \\| pipe line two line three <path> |",
      "| fail | W-03 | src/b.ts | zero line |",
      "| fail | W-04 | src/b.ts:5 | tie-break a |",
      "| fail | W-09 | src/b.ts:5 | tie-break z |",
      "| fail | W-05 | src/c.ts | no line |",
      "| not-evaluated | W-12 | src/a.ts:1 | warn note |",
      "",
    ].join("\n");
    expect(out.endsWith(expectedBlock)).toBe(true);
    expect(out).not.toContain("...and");
    expect(out).not.toContain("/Users/dev/");
    expect(out).not.toContain("ignored");
  });

  it("caps findings at 25 rows and emits exact overflow line", () => {
    const many = Array.from({ length: 27 }, (_, idx) =>
      finding({
        law: `W-${String(idx).padStart(2, "0")}`,
        file: "src/same.ts",
        line: idx + 1,
        fingerprint: `fp1:${String(idx).padStart(16, "0")}`,
      }),
    );
    const out = renderSummary(reportWithFindings(many));
    expect(out.endsWith("\n\n...and 2 more\n")).toBe(true);
    expect(out).toContain("W-24");
    expect(out).not.toContain("W-25");
  });

  it("renders exact workspace Members table with pass, skip, fail, and ending layers", () => {
    const base = buildReport();
    const failingLayer = {
      id: "tests",
      gate: 2 as const,
      tier: 1 as const,
      verdict: "fail" as const,
      required: true,
    };
    const report: Report = {
      ...base,
      class: "workspace-root",
      members: [
        memberEntry({ root: "packages/ok", package: "ok", passed: true, exit_code: 0 }),
        memberEntry({ root: "packages/skip", package: "skip", skipped: true }),
        memberEntry({
          root: "packages/bad",
          package: "bad",
          passed: false,
          exit_code: 1,
          layers: [failingLayer, { ...failingLayer, id: "coverage", gate: 3 as const }],
        }),
      ],
    };
    const expectedMembers = [
      "### Members",
      "",
      "| Root | Package | Class | Result | Ending layers |",
      "| --- | --- | --- | --- | --- |",
      "| packages/ok | ok | ts-library | pass | - |",
      "| packages/skip | skip | ts-library | skip | - |",
      "| packages/bad | bad | ts-library | fail (exit 1) | tests, coverage |",
    ].join("\n");
    expect(renderSummary(report)).toContain(`\n\n${expectedMembers}\n`);
  });
});
