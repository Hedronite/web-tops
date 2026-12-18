import type {
  CrapMetric,
  CoverageMetric,
  Finding,
  LayerReport,
  MemberLayer,
  MutationMetric,
  PageMetric,
  Verdict,
} from "../config/report.ts";
import type { RanReport } from "../gate/runner.ts";
import { completeFindings, type RawFinding } from "../report/findings.ts";
import { sourceReader } from "../gate/runner.ts";
import type { WorkspaceMember } from "./types.ts";

export interface MemberReport {
  readonly member: WorkspaceMember;
  readonly report: RanReport;
}

export interface LayerPair extends MemberReport {
  readonly layer: LayerReport;
}

export interface ReportProblem {
  readonly path: string;
  readonly message: string;
}

export function pairReports(
  members: readonly WorkspaceMember[],
  reports: readonly RanReport[],
): MemberReport[] {
  return members.flatMap((member, index) => {
    const report = reports[index];
    return report === undefined ? [] : [{ member, report }];
  });
}

const WORST_FIRST: readonly Verdict[] = [
  "fail",
  "refuse",
  "ack-missing",
  "not-run",
  "not-evaluated",
  "vacuous",
  "pass",
];

export function worstVerdict(verdicts: readonly Verdict[]): Verdict {
  return WORST_FIRST.find((verdict) => verdicts.includes(verdict)) ?? "skip";
}

export function entriesOf(pairs: readonly MemberReport[], id: string): LayerPair[] {
  return pairs.flatMap((pair) => {
    const layer = pair.report.layers.find((one) => one.id === id);
    return layer === undefined ? [] : [{ ...pair, layer }];
  });
}

function rawFile(member: WorkspaceMember, finding: Finding): { file?: string } {
  return finding.file === null ? {} : { file: `${member.root}/${finding.file}` };
}

function rawLine(finding: Finding): { line?: number } {
  return finding.line === null ? {} : { line: finding.line };
}

function rawLaw(finding: Finding): { law?: string } {
  return finding.law === null ? {} : { law: finding.law };
}

function rawRequired(finding: Finding): { required?: boolean } {
  return finding.required === undefined ? {} : { required: finding.required };
}

function rawAck(finding: Finding): { ack?: Finding["ack"] } {
  return finding.ack === undefined ? {} : { ack: finding.ack };
}

function rawSurvivor(finding: Finding): { survivor?: Finding["survivor"] } {
  return finding.survivor === undefined ? {} : { survivor: finding.survivor };
}

export function rawFinding(member: WorkspaceMember, finding: Finding): RawFinding {
  return {
    tool: finding.tool,
    rule: finding.rule,
    verdict: finding.verdict,
    message: finding.message,
    ...rawFile(member, finding),
    ...rawLine(finding),
    ...rawLaw(finding),
    ...rawRequired(finding),
    ...rawAck(finding),
    ...rawSurvivor(finding),
  };
}

export function aggregateFindings(pairs: readonly LayerPair[], rootDir: string): Finding[] {
  const raw = pairs.flatMap((pair) =>
    pair.layer.findings.map((finding) => rawFinding(pair.member, finding)),
  );
  return completeFindings(raw, sourceReader(rootDir));
}

export function coverageRows(pairs: readonly LayerPair[]): CoverageMetric[] {
  return pairs.flatMap((pair) =>
    (pair.layer.metrics.coverage ?? []).map((row) => ({
      ...row,
      file: `${pair.member.root}/${row.file}`,
    })),
  );
}

export function crapRows(pairs: readonly LayerPair[]): CrapMetric[] {
  return pairs.flatMap((pair) =>
    (pair.layer.metrics.crap ?? []).map((row) => ({
      ...row,
      file: `${pair.member.root}/${row.file}`,
    })),
  );
}

export function pagesRows(pairs: readonly LayerPair[]): PageMetric[] {
  return pairs.flatMap((pair) =>
    (pair.layer.metrics.pages ?? []).map((row) => ({
      ...row,
      route: `${pair.member.root}${row.route}`,
    })),
  );
}

export function mutationRows(pairs: readonly LayerPair[]): MutationMetric[] {
  return pairs.flatMap((pair) => {
    const metric = pair.layer.metrics.mutation;
    return metric === undefined ? [] : [metric];
  });
}

export function memberLayer(layer: LayerReport): MemberLayer {
  return {
    id: layer.id,
    gate: layer.gate,
    tier: layer.tier,
    verdict: layer.verdict,
    required: layer.required,
    ...(layer.reason === undefined ? {} : { reason: layer.reason }),
  };
}
