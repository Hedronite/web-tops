import { readFileSync } from "node:fs";
import { join } from "node:path";
import { validateReport, type GateReport, type LayerReport } from "../config/report.ts";
import { bootstrapProblem, scopeProblem } from "./bootstrap.ts";
import { projectBaseline } from "./project.ts";
import { isCountable } from "./state.ts";
import type { Finding } from "../config/report.ts";
import { describe, expect, it } from "vitest";
import type { Baseline } from "./types.ts";
import { ratchetBreaches } from "./compare.ts";
import { parseLock, serializeLock } from "../lock/format.ts";
import { toolNames, lockProblems } from "../lock/verify.ts";
import { ownValue } from "../config/own.ts";

const EMPTY: Baseline = {
  report_version: "0.3.0",
  subject: { package: "pkg", root: "." },
  crap: {},
  coverage: {},
  findings: {},
  fingerprints: [],
  census: {},
  pages: {},
};
const TOOLS = ["toString", "constructor", "__proto__"] as const;

describe("a baseline whose entries are prototype names", () => {
  it("inherits nothing for a coverage name, a crap key, a census kind or a page route", () => {
    expect(ratchetBreaches(EMPTY, EMPTY, 4)).toEqual([]);
    for (const name of TOOLS) {
      const base: Baseline = {
        ...EMPTY,
        coverage: { [name]: { lines_found: 10, lines_hit: 10 } },
        crap: { [name]: { complexity: 1, coverage: 1, crap: 1 } },
        census: { [name]: { count: 1, fingerprints: [] } },
        pages: { [name]: 100 },
      };
      expect(ratchetBreaches(base, base, 4), name).toEqual([]);
      const current: Baseline = { ...base, pages: { [name]: 200 } };
      expect(
        ratchetBreaches(base, current, 4).map((breach) => breach.rule),
        name,
      ).toContain("ratchet-pages-up");
    }
  });
  it("reports a findings rule and file of those names as own entries", () => {
    const base: Baseline = {
      ...EMPTY,
      findings: { toString: { ["__proto__"]: 5 } },
    };
    const current: Baseline = { ...EMPTY, findings: { toString: { ["__proto__"]: 9 } } };
    expect(ratchetBreaches(base, current, 4).map((breach) => breach.message)).toEqual([
      expect.stringContaining("toString in __proto__: 9 findings"),
    ]);
  });
});
describe("a report whose layer names and verdicts are unusual", () => {
  const source: unknown = JSON.parse(
    readFileSync(
      join(import.meta.dirname, "../../fixtures/report/shape/with-metrics.json"),
      "utf8",
    ),
  );
  const base = (): GateReport => {
    const result = validateReport(source);
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    return result.value;
  };
  const withLayer = (id: string, patch: Partial<LayerReport>, top: Partial<GateReport> = {}) => ({
    ...base(),
    ...top,
    layers: base().layers.map((layer) => (layer.id === id ? { ...layer, ...patch } : layer)),
  });
  it.each(["pass", "fail", "refuse", "vacuous", "not-evaluated", "ack-missing"] as const)(
    "reads a %s crap layer under a diff as a scope the baseline cannot hold",
    (verdict) => {
      expect(scopeProblem(withLayer("crap", { verdict }, { crap_scope: "diff" }))).toBeDefined();
    },
  );
  it("takes a skip, or a full run, as no scope problem", () => {
    expect(
      scopeProblem(withLayer("crap", { verdict: "skip" }, { crap_scope: "diff" })),
    ).toBeUndefined();
    expect(
      scopeProblem(withLayer("crap", { verdict: "pass" }, { crap_scope: "all" })),
    ).toBeUndefined();
  });
  it("treats refuse as a failure, keeps a finding with no required flag, and shows a layer with no rule", () => {
    const layer = base().layers[0];
    if (layer === undefined) throw new Error("no layers");
    const finding: Finding = {
      tool: "eslint",
      rule: "no-console",
      law: null,
      verdict: "fail",
      message: "no-console",
      file: "src/a.ts",
      line: 1,
      fingerprint: "fp1:0123456789abcdef",
    };
    const refused: LayerReport = {
      ...layer,
      id: "tests",
      verdict: "refuse",
      required: true,
      findings: [],
    };
    expect(bootstrapProblem({ ...base(), layers: [refused] })).toBe("tests is refuse");
    const held: LayerReport = { ...layer, id: "tests", verdict: "fail", findings: [finding] };
    expect(bootstrapProblem({ ...base(), layers: [held] })).toContain("no-console");
  });
  it("accepts a refused layer that holds its one counted finding", () => {
    const layer = base().layers[0];
    if (layer === undefined) throw new Error("no layers");
    const finding: Finding = {
      tool: "eslint",
      rule: "no-console",
      law: null,
      verdict: "fail",
      message: "no-console",
      file: "src/a.ts",
      line: 1,
      fingerprint: "fp1:0123456789abcdef",
    };
    const refused: LayerReport = {
      ...layer,
      id: "hygiene",
      verdict: "refuse",
      required: true,
      findings: [finding],
    };
    expect(bootstrapProblem({ ...base(), layers: [refused] })).toBeUndefined();
  });
  it("counts a not-evaluated finding whose required flag is omitted", () => {
    const layer = base().layers[0];
    if (layer === undefined) throw new Error("no layers");
    const finding: Finding = {
      tool: "webtops",
      rule: "probe-gap",
      law: null,
      verdict: "not-evaluated",
      message: "probe-gap",
      file: "src/a.ts",
      line: 1,
      fingerprint: "fp1:0123456789abcdef",
    };
    const layerReport: LayerReport = {
      ...layer,
      id: "tests",
      verdict: "fail",
      required: true,
      findings: [finding],
    };
    expect(bootstrapProblem({ ...base(), layers: [layerReport] })).toBe(
      "tests is fail (probe-gap)",
    );
  });
  it("counts findings whose rule and file are prototype names as own entries", () => {
    const layer = base().layers[0];
    if (layer === undefined) throw new Error("no layers");
    const finding = (rule: string, file: string): Finding => ({
      tool: "eslint",
      rule,
      law: null,
      verdict: "fail",
      message: rule,
      file,
      line: 1,
      fingerprint: "fp1:0123456789abcdef",
    });
    const report: GateReport = {
      ...base(),
      layers: [
        {
          ...layer,
          id: "hygiene",
          verdict: "fail",
          required: true,
          findings: [
            finding("__proto__", "toString"),
            finding("__proto__", "toString"),
            finding("constructor", "__proto__"),
          ],
        },
      ],
    };
    const out = projectBaseline(report);
    expect(Object.hasOwn(out.findings, "__proto__")).toBe(true);
    expect(ownValue(ownValue(out.findings, "__proto__"), "toString")).toBe(2);
    expect(ownValue(ownValue(out.findings, "constructor"), "__proto__")).toBe(1);
    expect(Object.getPrototypeOf(out.findings)).toBe(Object.prototype);
  });
  it.each(["toString", "constructor", "__proto__"])(
    "refuses a failing layer named %s, which the prototype must not answer for",
    (id) => {
      const layer = base().layers[0];
      if (layer === undefined) throw new Error("no layers");
      const failing: LayerReport = {
        ...layer,
        id,
        verdict: "fail",
        required: true,
        findings: [
          {
            tool: "webtops",
            rule: "unknown",
            law: null,
            verdict: "fail",
            message: "unknown",
            file: null,
            line: null,
            fingerprint: "fp1:0123456789abcdef",
          },
        ],
      };
      const report: GateReport = { ...base(), layers: [failing] };
      expect(bootstrapProblem(report)).toBeDefined();
    },
  );
});
describe("a lock whose tools are prototype names", () => {
  it("names them, and reports each as not installed with its locked version", () => {
    const text = "toString: 1.0.0\nconstructor: 2.0.0\n__proto__: 3.0.0\n";
    const parsed = parseLock(text);
    if (!parsed.ok) throw new Error("parse refused");
    expect(toolNames(parsed.lock)).toEqual([...TOOLS]);
    const problems = lockProblems(parsed.lock, process.cwd(), {});
    for (const tool of TOOLS) {
      expect(problems, tool).toContain(
        `${tool}: locked ${String(ownValue(parsed.lock, tool))}, not installed`,
      );
    }
    const again = parseLock(serializeLock(parsed.lock));
    expect(again.ok).toBe(true);
  });
});

describe("what a baseline counts", () => {
  it("counts a tool finding with a file, and never a webtops note", () => {
    expect(isCountable({ tool: "eslint", file: "src/a.ts" })).toBe(true);
    expect(isCountable({ tool: "webtops", file: "src/a.ts" })).toBe(false);
    expect(isCountable({ tool: "webtops", file: null })).toBe(false);
    expect(isCountable({ tool: "eslint", file: null })).toBe(false);
  });
});

describe("a ratchet against an empty baseline", () => {
  const names = ["toString", "constructor", "__proto__"] as const;
  it("takes a CRAP row named for a prototype member as new, not as a rise", () => {
    const crap = Object.fromEntries(
      names.map((name) => [name, { complexity: 10, coverage: 1, crap: 40 }]),
    );
    const breaches = ratchetBreaches(EMPTY, { ...EMPTY, crap }, 4);
    expect(breaches.map((breach) => breach.rule)).toEqual([
      "ratchet-crap-new",
      "ratchet-crap-new",
      "ratchet-crap-new",
    ]);
  });
  it("counts a findings file named for a prototype member as new findings", () => {
    const findings = { "no-console": Object.fromEntries(names.map((name) => [name, 3])) };
    const breaches = ratchetBreaches(
      { ...EMPTY, findings: { "no-console": {} } },
      { ...EMPTY, findings },
      4,
    );
    expect(breaches.map((breach) => breach.message)).toEqual(
      names.map((name) => `no-console in ${name}: 3 findings, above its baseline 0`),
    );
  });
});
