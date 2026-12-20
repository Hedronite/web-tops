import {
  REPORT_VERSION,
  summarizeLaws,
  type LayerReport,
  type LawsSummary,
  type MemberSummary,
  type RunBlock,
} from "../config/report.ts";
import type { GateOptions, RunDescription } from "../gate/types.ts";
import { endsRun } from "../config/report.ts";
import type { Counts } from "../report/types.ts";
import type { RanReport } from "../gate/runner.ts";
import { hasRun } from "../report/types.ts";
import { aggregateLayer } from "./rollup-layers.ts";
import { memberLayer, pairReports, type MemberReport, type ReportProblem } from "./rollup-model.ts";
import type { WorkspaceMember, WorkspaceRoot } from "./types.ts";

export interface WorkspaceRollupInput {
  readonly root: WorkspaceRoot;
  readonly members: readonly WorkspaceMember[];
  readonly reports: readonly RanReport[];
  readonly options: GateOptions;
  readonly run: RunDescription;
  readonly problems?: readonly ReportProblem[];
}

function skippedFields(report: RanReport): { skipped?: boolean; skip_reason?: string } {
  const fields: { skipped?: boolean; skip_reason?: string } = {};
  if (report.skipped !== undefined) fields.skipped = report.skipped;
  if (report.skip_reason !== undefined) fields.skip_reason = report.skip_reason;
  return fields;
}

function memberSummary(member: WorkspaceMember, report: RanReport): MemberSummary {
  const passed = report.passed ?? report.exit_code === 0;
  return {
    package: report.package ?? member.package,
    root: member.root,
    class: report.class,
    enforce: report.enforce,
    enforced: report.enforced,
    passed,
    exit_code: report.exit_code,
    counts: report.counts,
    layers: report.layers.map(memberLayer),
    report_path: member.reportPathRelative,
    ...skippedFields(report),
  };
}

function crapScopeOf(pairs: readonly MemberReport[]): "all" | "diff" {
  return pairs.length > 0 && pairs.every((pair) => pair.report.crap_scope === "all")
    ? "all"
    : "diff";
}

function lawsField(layers: readonly LayerReport[]): { laws?: LawsSummary } {
  const layer = layers.find((one) => one.id === "laws");
  return layer !== undefined && hasRun(layer.verdict)
    ? { laws: summarizeLaws(layer.findings, "workspace-root") }
    : {};
}

function configuredBase(root: WorkspaceRoot): string | undefined {
  return root.config.gates?.mutation?.base;
}

/** The workspace base ref: `--base`, else the root config's mutation base, else origin/main. */
export function workspaceBase(options: GateOptions, root: WorkspaceRoot): string {
  const explicit = options.base ?? configuredBase(root);
  return explicit ?? "origin/main";
}

function runBlockOf(run: RunDescription): RunBlock {
  return { sha: run.sha, bun: run.bun, node: run.node, tools: run.tools, seed: null };
}

function allMembersPassed(members: readonly MemberSummary[]): boolean {
  return members.every((member) => member.passed);
}

function countsOfLayers(layers: readonly LayerReport[]): Counts {
  const among = (verdicts: readonly string[]): number =>
    layers.filter((layer) => verdicts.includes(layer.verdict)).length;
  return {
    in_range: layers.length - among(["skip"]),
    ran: layers.length - among(["skip", "not-run"]),
    failed: layers.filter((layer) => endsRun(layer.verdict, layer.required)).length,
    not_evaluated: among(["not-evaluated"]),
    required_not_evaluated: layers.filter(
      (layer) => layer.verdict === "not-evaluated" && layer.required,
    ).length,
  };
}

function exitCodeOfWorkspace(passed: boolean, enforced: boolean): 0 | 1 {
  return passed || !enforced ? 0 : 1;
}

function workspacePassed(
  problems: readonly ReportProblem[],
  members: readonly MemberSummary[],
  layers: readonly LayerReport[],
): boolean {
  return (
    problems.length === 0 &&
    allMembersPassed(members) &&
    layers.every((layer) => !endsRun(layer.verdict, layer.required))
  );
}

const IDS = ["hygiene", "tests", "coverage", "crap", "mutation", "build-output", "laws"] as const;

/** Rolls up member reports into the workspace-root aggregate report (WEB_TOPS.md section 6.6). */
export function rollupWorkspace(input: WorkspaceRollupInput): RanReport {
  const pairs = pairReports(input.members, input.reports);
  const layers = IDS.map((id) => aggregateLayer(id, pairs, input.root.dir));
  const members = pairs.map((pair) => memberSummary(pair.member, pair.report));
  const problems = input.problems ?? [];
  const passed = workspacePassed(problems, members, layers);
  const enforced = input.root.config.enforce !== "advisory";
  const report: RanReport = {
    report_version: REPORT_VERSION,
    protocol: input.root.protocol,
    package: input.root.config.package,
    class: "workspace-root",
    enforce: input.root.config.enforce,
    enforced,
    base: workspaceBase(input.options, input.root),
    max_tier: input.options.maxTier,
    only: input.options.only ?? null,
    keep_going: input.options.keepGoing,
    subject: { package: input.root.package, root: "." },
    run: runBlockOf(input.run),
    passed,
    crap_scope: crapScopeOf(pairs),
    exit_code: exitCodeOfWorkspace(passed, enforced),
    counts: countsOfLayers(layers),
    problems: [...problems],
    layers,
    ...(members.length === 0 ? {} : { members }),
    ...lawsField(layers),
  };
  return report;
}
