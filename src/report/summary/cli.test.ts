import { rmSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { runReportCli } from "../../cli/report.ts";
import { buildReport } from "../../config/test-support-report.ts";
import { madeDirs, put, tempDir } from "../../init/test-support.ts";
import type { Finding, Report } from "../types.ts";

afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

async function cli(argv: readonly string[], cwd: string) {
  let out = "";
  let err = "";
  const code = await runReportCli(argv, {
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
    cwd,
    env: {},
  });
  return { code, out, err };
}

function failingFinding(file: string, fingerprint: string): Finding {
  return {
    tool: "eslint",
    rule: "no-explicit-any",
    law: "W-01",
    verdict: "refuse",
    message: "no any",
    file,
    line: 4,
    fingerprint,
  };
}

function memberReport(file: string, fingerprint: string): Report {
  const base = buildReport({ hygiene: "refuse" });
  const [first, ...rest] = base.layers;
  if (first === undefined) throw new Error("expected layer");
  const finding = failingFinding(file, fingerprint);
  return {
    ...base,
    exit_code: 1,
    layers: [
      {
        ...first,
        findings: [finding],
        metrics: { findings: [{ rule: finding.rule, file, count: 1 }] },
      },
      ...rest,
    ],
  };
}

function workspaceRootReport(memberPath: string): Report {
  const base = buildReport({ hygiene: "refuse" });
  return {
    ...base,
    class: "workspace-root",
    layers: base.layers.map((layer) => ({ ...layer, findings: [], metrics: {} })),
    members: [
      {
        package: "pkg-a",
        root: "packages/a",
        class: "ts-library",
        enforce: "hard",
        enforced: true,
        passed: false,
        exit_code: 1,
        counts: base.counts,
        layers: base.layers.map((layer) => ({
          id: layer.id,
          gate: layer.gate,
          tier: layer.tier,
          verdict: layer.verdict,
          required: layer.required,
        })),
        report_path: memberPath,
      },
    ],
  };
}

describe("webtops report --format summary", () => {
  it.each([["--format", "summary"], ["--format=summary"]])(
    "prints Markdown summary and exits 0 with %s",
    async (...argv) => {
      const dir = tempDir();
      put(
        dir,
        ".web-tops/report.json",
        JSON.stringify(memberReport("src/a.ts", "fp1:aaaaaaaaaaaaaaaa")),
      );
      const { code, out, err } = await cli(argv, dir);
      expect(code).toBe(0);
      expect(err).toBe("");
      expect(out).toContain("## Web-TOPS Gate — FAIL (exit 1)");
      expect(out).toContain("| refuse | W-01 | src/a.ts:4 | no any |");
    },
  );

  it("advertises summary in usage on bad format", async () => {
    const dir = tempDir();
    put(dir, ".web-tops/report.json", JSON.stringify(buildReport()));
    const { code, err } = await cli(["--format", "pdf"], dir);
    expect(code).toBe(2);
    expect(err).toContain("text|json|html|sarif|summary");
  });

  it("hydrates workspace member findings safely inside cwd for summary output", async () => {
    const dir = tempDir();
    put(
      dir,
      "packages/a/.web-tops/report.json",
      JSON.stringify(memberReport("src/m.ts", "fp1:bbbbbbbbbbbbbbbb")),
    );
    put(
      dir,
      ".web-tops/report.json",
      JSON.stringify(workspaceRootReport("packages/a/.web-tops/report.json")),
    );
    const { code, out } = await cli(["--format", "summary"], dir);
    expect(code).toBe(0);
    expect(out).toContain("### Members");
    expect(out).toContain("| refuse | W-01 | packages/a/src/m.ts:4 | no any |");
  });
});
