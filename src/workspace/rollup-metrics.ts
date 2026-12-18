import {
  COUNTED_LAYERS,
  countsByRuleFile,
  type Finding,
  type LayerReport,
  type Metrics,
  type MutationMetric,
  type Verdict,
} from "../config/report.ts";
import { coverageRows, crapRows, mutationRows, pagesRows, type LayerPair } from "./rollup-model.ts";

const GATE_ENTRIES: readonly (readonly [string, LayerReport["gate"]])[] = [
  ["hygiene", 1],
  ["tests", 2],
  ["coverage", 3],
  ["crap", 4],
  ["mutation", 5],
  ["build-output", 6],
  ["laws", "laws"],
];
const GATES: ReadonlyMap<string, LayerReport["gate"]> = new Map(GATE_ENTRIES);

export function gateOf(id: string): LayerReport["gate"] {
  return GATES.get(id) ?? "laws";
}

function sumMutation(rows: readonly MutationMetric[]): MutationMetric {
  const sums = {
    killed: 0,
    timeout: 0,
    survived: 0,
    no_coverage: 0,
    runtime_error: 0,
    compile_error: 0,
    ignored: 0,
  };
  for (const row of rows) {
    sums.killed += row.killed;
    sums.timeout += row.timeout;
    sums.survived += row.survived;
    sums.no_coverage += row.no_coverage;
    sums.runtime_error += row.runtime_error;
    sums.compile_error += row.compile_error;
    sums.ignored += row.ignored;
  }
  return sums;
}

function countedMetrics(findings: readonly Finding[]): Metrics {
  const rows = countsByRuleFile(findings);
  return rows.length === 0 ? {} : { findings: rows };
}

function coverageMetrics(pairs: readonly LayerPair[]): Metrics {
  const rows = coverageRows(pairs);
  return rows.length === 0 ? {} : { coverage: rows };
}

function crapMetrics(pairs: readonly LayerPair[]): Metrics {
  const rows = crapRows(pairs);
  return rows.length === 0 ? {} : { crap: rows };
}

function mutationMetrics(pairs: readonly LayerPair[]): Metrics {
  const rows = mutationRows(pairs);
  return rows.length === 0 ? {} : { mutation: sumMutation(rows) };
}

function pagesMetrics(pairs: readonly LayerPair[]): Metrics {
  const rows = pagesRows(pairs);
  return rows.length === 0 ? {} : { pages: rows };
}

function emptyMetrics(): Metrics {
  return {};
}

type MetricsBuilder = (findings: readonly Finding[], pairs: readonly LayerPair[]) => Metrics;

const METRICS: ReadonlyMap<string, MetricsBuilder> = new Map<string, MetricsBuilder>([
  ["hygiene", (findings: readonly Finding[]) => countedMetrics(findings)],
  ["laws", (findings: readonly Finding[]) => countedMetrics(findings)],
  [
    "coverage",
    (_findings: readonly Finding[], pairs: readonly LayerPair[]) => coverageMetrics(pairs),
  ],
  ["crap", (_findings: readonly Finding[], pairs: readonly LayerPair[]) => crapMetrics(pairs)],
  [
    "mutation",
    (_findings: readonly Finding[], pairs: readonly LayerPair[]) => mutationMetrics(pairs),
  ],
  [
    "build-output",
    (_findings: readonly Finding[], pairs: readonly LayerPair[]) => pagesMetrics(pairs),
  ],
  ["tests", () => emptyMetrics()],
]);

export function metricsFor(
  id: string,
  findings: readonly Finding[],
  pairs: readonly LayerPair[],
): Metrics {
  const build = METRICS.get(id);
  return build === undefined ? {} : build(findings, pairs);
}

export function usableMetrics(id: string): boolean {
  return COUNTED_LAYERS.has(id);
}

function distinctReasons(pairs: readonly LayerPair[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const pair of pairs) {
    const reason = pair.layer.reason;
    if (reason !== undefined && !seen.has(reason)) {
      seen.add(reason);
      out.push(reason);
    }
  }
  return out;
}

export function aggregateReason(verdict: Verdict, pairs: readonly LayerPair[]): string | undefined {
  if (verdict !== "skip" && verdict !== "not-run") return undefined;
  const reasons = distinctReasons(pairs);
  return reasons.length === 0 ? "all members skip this layer" : reasons.join("; ");
}

export function maxTier(pairs: readonly LayerPair[]): LayerReport["tier"] {
  let max: LayerReport["tier"] = 0;
  for (const pair of pairs) {
    if (pair.layer.tier > max) max = pair.layer.tier;
  }
  return max;
}

export function totalDuration(pairs: readonly LayerPair[]): number {
  return pairs.reduce((sum, pair) => sum + (pair.layer.duration_ms ?? 0), 0);
}
