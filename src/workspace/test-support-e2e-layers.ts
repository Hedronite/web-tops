import type { GateConfig, Layer, LayerResult } from "../gate/types.ts";
import type { RawFinding } from "../report/findings.ts";

export interface E2eBehavior {
  readonly annotate?: boolean;
  readonly failPackage?: string;
  readonly crapNew?: boolean;
  readonly raised?: boolean;
  readonly coverageHit?: number;
}

function installFindings(config: GateConfig): readonly RawFinding[] {
  const install = config.hygiene.steps.install;
  if (install?.enabled !== false) return [];
  return [
    {
      tool: "webtops",
      rule: "step:install",
      verdict: "skip",
      message: install.reason ?? "disabled",
    },
  ];
}

function noteFindings(behavior: E2eBehavior): readonly RawFinding[] {
  if (behavior.annotate !== true) return [];
  return [
    {
      tool: "eslint",
      rule: "note",
      verdict: "pass",
      message: "same note",
      file: "src/index.ts",
      line: 1,
    },
  ];
}

function hygieneResult(config: GateConfig, behavior: E2eBehavior): LayerResult {
  const findings = [...installFindings(config), ...noteFindings(behavior)];
  return { verdict: "pass", findings, artifacts: {} };
}

function testsResult(config: GateConfig, behavior: E2eBehavior): LayerResult {
  if (behavior.failPackage !== config.package)
    return { verdict: "pass", findings: [], artifacts: {} };
  const finding: RawFinding = {
    tool: "vitest",
    rule: "test-failed",
    verdict: "fail",
    message: "a test failed",
    file: "src/index.ts",
    line: 1,
  };
  return { verdict: "fail", findings: [finding], artifacts: {} };
}

function coverageResult(config: GateConfig, behavior: E2eBehavior): LayerResult {
  const cli = config.class === "cli";
  const found = cli ? 2 : 1;
  const hit = behavior.coverageHit ?? found;
  return {
    verdict: "pass",
    findings: [],
    artifacts: {},
    metrics: { coverage: [{ file: "src/index.ts", lines_found: found, lines_hit: hit }] },
  };
}

function crapResult(_config: GateConfig, behavior: E2eBehavior): LayerResult {
  const existing = {
    file: "src/index.ts",
    name: "existing",
    line: 1,
    complexity: 2,
    coverage: 1,
    crap: behavior.raised === true ? 3 : 2,
  };
  const rows = [existing];
  if (behavior.crapNew === true) {
    rows.push({
      file: "src/index.ts",
      name: "newFn",
      line: 5,
      complexity: 5,
      coverage: 1,
      crap: 5,
    });
  }
  return { verdict: "pass", findings: [], artifacts: {}, metrics: { crap: rows } };
}

const passResult: ResultFn = () => ({ verdict: "pass", findings: [], artifacts: {} });

type ResultFn = (config: GateConfig, behavior: E2eBehavior) => LayerResult;
type LayerSpec = readonly [string, Layer["gate"], readonly string[], ResultFn];

const LAYER_SPECS: readonly LayerSpec[] = [
  ["hygiene", 1, [], hygieneResult],
  ["tests", 2, [], testsResult],
  ["coverage", 3, [], coverageResult],
  ["crap", 4, [], crapResult],
  ["mutation", 5, [], passResult],
  ["build-output", 6, [], passResult],
  ["laws", "laws", ["hygiene"], passResult],
];

export function fakeLayers(config: GateConfig, behavior: E2eBehavior = {}): readonly Layer[] {
  return LAYER_SPECS.map(([id, gate, requires, make]) => ({
    id,
    gate,
    tier: 1,
    classes: [config.class],
    requires,
    produces: [],
    consumes: [],
    run: () => Promise.resolve(make(config, behavior)),
  }));
}
