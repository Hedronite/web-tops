import type { LayerReport } from "../config/report.ts";
import {
  aggregateReason,
  gateOf,
  maxTier,
  metricsFor,
  totalDuration,
  usableMetrics,
} from "./rollup-metrics.ts";
import { aggregateFindings, entriesOf, worstVerdict, type MemberReport } from "./rollup-model.ts";

/** Rolls one built-in layer up from all member reports for that id. */
export function aggregateLayer(
  id: string,
  base: readonly MemberReport[],
  rootDir: string,
): LayerReport {
  const pairs = entriesOf(base, id);
  const findings = aggregateFindings(pairs, rootDir);
  const verdict = worstVerdict(pairs.map((pair) => pair.layer.verdict));
  const required = pairs.some((pair) => pair.layer.required);
  const reason = aggregateReason(verdict, pairs);
  return {
    id,
    gate: gateOf(id),
    tier: maxTier(pairs),
    required,
    verdict,
    ...(reason === undefined ? {} : { reason }),
    findings,
    metrics: metricsFor(id, usableMetrics(id) ? findings : [], pairs),
    artifacts: [],
    duration_ms: totalDuration(pairs),
  };
}
