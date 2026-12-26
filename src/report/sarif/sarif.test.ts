import { describe, expect, it } from "vitest";
import { buildReport } from "../../config/test-support-report.ts";
import { renderReport } from "../render.ts";
import type { Finding, Report } from "../types.ts";
import { renderSarif } from "./index.ts";
import { ruleIdOf, sarifLevel, type SarifLog } from "./map.ts";

function finding(overrides: Partial<Finding>): Finding {
  return {
    tool: "eslint",
    rule: "no-explicit-any",
    law: null,
    verdict: "fail",
    message: "unexpected any",
    file: "src/a.ts",
    line: 12,
    fingerprint: "fp1:0123456789abcdef",
    ...overrides,
  };
}

function reportWith(
  findings: readonly Finding[],
  tools: Readonly<Record<string, string>> = {},
): Report {
  const base = buildReport();
  const [first, ...rest] = base.layers;
  if (first === undefined) throw new Error("expected base layer");
  return {
    ...base,
    run: { ...base.run, tools },
    layers: [{ ...first, findings }, ...rest],
  };
}

function isSarifLog(value: unknown): value is SarifLog {
  return (
    typeof value === "object" &&
    value !== null &&
    Reflect.get(value, "version") === "2.1.0" &&
    Array.isArray(Reflect.get(value, "runs"))
  );
}

function parseSarif(text: string): SarifLog {
  expect(text.endsWith("\n")).toBe(true);
  const parsed: unknown = JSON.parse(text);
  if (!isSarifLog(parsed)) throw new Error("not a SARIF 2.1.0 log");
  return parsed;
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

function firstRegion(
  result:
    | {
        readonly locations?: readonly {
          readonly physicalLocation: { readonly region?: { readonly startLine: number } };
        }[];
      }
    | undefined,
) {
  const loc = result?.locations?.[0];
  return loc?.physicalLocation.region;
}

function firstRun(text: string) {
  const run = parseSarif(text).runs[0];
  if (run === undefined) throw new Error("expected first SARIF run");
  return run;
}

describe("SARIF mapping helpers", () => {
  it("maps every verdict strictly to SARIF levels or omission", () => {
    for (const verdict of ["fail", "refuse", "ack-missing", "not-run"] as const) {
      expect(sarifLevel(finding({ verdict }))).toBe("error");
    }
    expect(sarifLevel(finding({ verdict: "not-evaluated", required: true }))).toBe("error");
    expect(sarifLevel(finding({ verdict: "not-evaluated", required: false }))).toBe("warning");
    expect(sarifLevel(finding({ verdict: "not-evaluated" }))).toBe("warning");
    for (const verdict of ["pass", "skip", "vacuous"] as const) {
      expect(sarifLevel(finding({ verdict }))).toBeUndefined();
    }
  });

  it("prefers law id over tool/rule", () => {
    expect(ruleIdOf(finding({ law: "W-01" }))).toBe("W-01");
    expect(ruleIdOf(finding({ law: null, tool: "tsc", rule: "TS2322" }))).toBe("tsc/TS2322");
  });
});

describe("renderSarif", () => {
  it("emits an empty results array and rules array on a green report", () => {
    const log = parseSarif(renderSarif(buildReport()));
    expect(log.version).toBe("2.1.0");
    expect(log.$schema).toBe("https://json.schemastore.org/sarif-2.1.0.json");
    expect(firstRun(renderSarif(buildReport())).tool.driver).toMatchObject({
      name: "web-tops",
      informationUri: "https://github.com/Hedronite/web-tops",
      rules: [],
    });
    expect(firstRun(renderSarif(buildReport())).results).toEqual([]);
  });

  it("picks driver version from @hedronite/web-tops, then webtops, then protocol", () => {
    const r1 = reportWith([], { "@hedronite/web-tops": "0.8.0", webtops: "0.7.1" });
    const r2 = reportWith([], { webtops: "0.7.1" });
    const r3 = reportWith([], {});
    expect(firstRun(renderSarif(r1)).tool.driver.version).toBe("0.8.0");
    expect(firstRun(renderSarif(r2)).tool.driver.version).toBe("0.7.1");
    expect(firstRun(renderSarif(r3)).tool.driver.version).toBe(r3.protocol);
  });

  it("emits sorted deduplicated rules, scrubbed messages, and valid regions", () => {
    const report = reportWith([
      finding({
        law: "W-01",
        verdict: "refuse",
        file: "/Users/dev/app/src/abs.ts",
        line: 0,
        fingerprint: "fp1:bbbbbbbbbbbbbbbb",
      }),
      finding({
        tool: "tsc",
        rule: "TS2322",
        law: null,
        message: "error in /Users/dev/app/src/z.ts",
        file: "src/z.ts",
        line: 1,
        fingerprint: "fp1:aaaaaaaaaaaaaaaa",
      }),
      finding({
        law: "W-01",
        verdict: "not-evaluated",
        required: false,
        file: "src/b.ts",
        line: 1.5,
        fingerprint: "fp1:cccccccccccccccc",
      }),
      finding({
        law: "W-01",
        verdict: "refuse",
        file: "src/zero.ts",
        line: 0,
        fingerprint: "fp1:dddddddddddddddd",
      }),
      finding({ verdict: "pass", file: "src/ok.ts" }),
    ]);
    const text = renderReport(report, "sarif");
    expect(text).toBe(renderSarif(report));
    const run = firstRun(text);
    expect(run.tool.driver.rules.map((rule) => rule.id)).toEqual(["tsc/TS2322", "W-01"]);
    expect(run.results).toHaveLength(4);
    const [first, second, third, fourth] = run.results;
    expect(first?.locations).toBeUndefined();
    expect(second).toMatchObject({
      ruleId: "tsc/TS2322",
      level: "error",
      message: { text: "error in <path>" },
      partialFingerprints: { "webtops/v1": "fp1:aaaaaaaaaaaaaaaa" },
      locations: [
        { physicalLocation: { artifactLocation: { uri: "src/z.ts" }, region: { startLine: 1 } } },
      ],
    });
    expect(third).toMatchObject({
      ruleId: "W-01",
      level: "warning",
      locations: [{ physicalLocation: { artifactLocation: { uri: "src/b.ts" } } }],
    });
    expect(firstRegion(third)).toBeUndefined();
    expect(firstRegion(fourth)).toBeUndefined();
  });

  it("prefixes non-dot workspace member roots onto URIs and fingerprints", () => {
    const run = firstRun(
      renderSarif(buildReport(), [
        {
          finding: finding({ file: "src/a.ts", line: 3, fingerprint: "fp1:1111111111111111" }),
          memberRoot: "packages/core",
        },
        {
          finding: finding({ file: "src/b.ts", line: 1, fingerprint: "fp1:2222222222222222" }),
          memberRoot: ".",
        },
      ]),
    );
    expect(run.results[0]?.partialFingerprints["webtops/v1"]).toBe(
      "packages/core:fp1:1111111111111111",
    );
    expect(firstUri(run.results[0])).toBe("packages/core/src/a.ts");
    expect(run.results[1]?.partialFingerprints["webtops/v1"]).toBe("fp1:2222222222222222");
  });
});
