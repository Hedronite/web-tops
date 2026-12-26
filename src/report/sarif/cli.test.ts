import { rmSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { runReportCli } from "../../cli/report.ts";
import { buildReport } from "../../config/test-support-report.ts";
import { madeDirs, put, tempDir } from "../../init/test-support.ts";
import type { Finding, Report } from "../types.ts";
import type { SarifLog } from "./map.ts";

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

function isSarifLog(value: unknown): value is SarifLog {
  return (
    typeof value === "object" &&
    value !== null &&
    Reflect.get(value, "version") === "2.1.0" &&
    Array.isArray(Reflect.get(value, "runs"))
  );
}

function firstUri(
  result:
    | {
        readonly locations?: readonly {
          readonly physicalLocation: { readonly artifactLocation: { readonly uri: string } };
        }[];
      }
    | undefined,
): string | undefined {
  const loc = result?.locations?.[0];
  return loc?.physicalLocation.artifactLocation.uri;
}

function parseResults(text: string) {
  const parsed: unknown = JSON.parse(text);
  if (!isSarifLog(parsed)) throw new Error("not a SARIF 2.1.0 log");
  return parsed.runs[0]?.results ?? [];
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

function workspaceRootReport(memberPath: string, withInline: boolean): Report {
  const base = buildReport({ hygiene: "refuse" });
  const [first, ...rest] = base.layers;
  if (first === undefined) throw new Error("expected layer");
  const file = "packages/a/src/x.ts";
  const finding = failingFinding(file, "fp1:1111111111111111");
  const layers = withInline
    ? [
        {
          ...first,
          findings: [finding],
          metrics: { findings: [{ rule: finding.rule, file, count: 1 }] },
        },
        ...rest,
      ]
    : base.layers.map((layer) => ({ ...layer, findings: [], metrics: {} }));
  return {
    ...base,
    class: "workspace-root",
    layers,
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

describe("webtops report --format sarif", () => {
  it.each([["--format", "sarif"], ["--format=sarif"]])(
    "prints valid SARIF 2.1.0 and exits 0 with %s",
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
      expect(parseResults(out)).toHaveLength(1);
    },
  );

  it("advertises sarif in usage on bad format", async () => {
    const dir = tempDir();
    put(dir, ".web-tops/report.json", JSON.stringify(buildReport()));
    const { code, err } = await cli(["--format", "pdf"], dir);
    expect(code).toBe(2);
    expect(err).toContain("text|json|html|sarif");
  });

  it("hydrates workspace member reports strictly inside cwd when root layers have no inline findings", async () => {
    const dir = tempDir();
    put(
      dir,
      "packages/a/.web-tops/report.json",
      JSON.stringify(memberReport("src/m.ts", "fp1:bbbbbbbbbbbbbbbb")),
    );
    put(
      dir,
      ".web-tops/report.json",
      JSON.stringify(workspaceRootReport("packages/a/.web-tops/report.json", false)),
    );
    const { code, out } = await cli(["--format", "sarif"], dir);
    expect(code).toBe(0);
    const first = parseResults(out)[0];
    expect(firstUri(first)).toBe("packages/a/src/m.ts");
    expect(first?.partialFingerprints["webtops/v1"]).toBe("packages/a:fp1:bbbbbbbbbbbbbbbb");
  });

  it("does not double-count rolled-up workspace findings and ignores escaping or missing member paths", async () => {
    const dir = tempDir();
    put(
      dir,
      "packages/a/.web-tops/report.json",
      JSON.stringify(memberReport("src/m.ts", "fp1:cccccccccccccccc")),
    );
    put(
      dir,
      ".web-tops/report.json",
      JSON.stringify(workspaceRootReport("packages/a/.web-tops/report.json", true)),
    );
    const inlineResults = parseResults((await cli(["--format", "sarif"], dir)).out);
    expect(inlineResults).toHaveLength(1);
    expect(inlineResults[0]?.partialFingerprints["webtops/v1"]).toBe("fp1:1111111111111111");

    const escapeDir = tempDir();
    put(
      escapeDir,
      ".web-tops/report.json",
      JSON.stringify(workspaceRootReport("../outside.json", false)),
    );
    const esc = await cli(["--format", "sarif"], escapeDir);
    expect(esc.code === 2 || parseResults(esc.out).length === 0).toBe(true);

    const missingDir = tempDir();
    put(
      missingDir,
      ".web-tops/report.json",
      JSON.stringify(workspaceRootReport("packages/a/.web-tops/missing.json", false)),
    );
    expect(parseResults((await cli(["--format", "sarif"], missingDir)).out)).toEqual([]);
  });
});
