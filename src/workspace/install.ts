import {
  countsByRuleFile,
  endsRun,
  REPORT_VERSION,
  type Finding,
  type LayerReport,
  type Verdict,
} from "../config/report.ts";
import type { GateOptions } from "../gate/types.ts";
import { profileFor } from "../config/profiles.ts";
import { requiredLayers } from "../config/required.ts";
import type { ExecResult } from "../gate/types.ts";
import type { RawFinding } from "../report/findings.ts";
import { completeFindings } from "../report/findings.ts";
import type { RanReport } from "../gate/runner.ts";
import type { WorkspaceMember } from "./types.ts";

export const INSTALL_REASON = "workspace-root installs once at root";
export const STOPPED = "stopped: install failed";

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

function gateOf(id: string): LayerReport["gate"] {
  return GATES.get(id) ?? "laws";
}

function requiredIds(member: WorkspaceMember): readonly string[] {
  const profile = profileFor(member.config.class);
  return profile === undefined ? [] : requiredLayers(profile);
}

function requiredOf(member: WorkspaceMember, id: string): boolean {
  return requiredIds(member).includes(id);
}

function installFinding(reason: string): Finding[] {
  const raw: RawFinding = {
    tool: "bun",
    rule: "install-failed",
    verdict: "fail",
    message: `bun install --frozen-lockfile failed: ${reason}`,
  };
  return completeFindings([raw], () => undefined);
}

function synthVerdict(id: string, failed: boolean): Verdict {
  return failed && id === "hygiene" ? "fail" : "not-run";
}

function synthFindings(
  id: string,
  failed: boolean,
  findings: readonly Finding[],
): readonly Finding[] {
  return failed && id === "hygiene" ? findings : [];
}

function synthReason(verdict: Verdict): { reason?: string } {
  return verdict === "not-run" ? { reason: STOPPED } : {};
}

function malformedHygieneMetrics(id: string, findings: readonly Finding[]): LayerReport["metrics"] {
  if (id !== "hygiene" || findings.length === 0) return {};
  const rows = countsByRuleFile(findings);
  return rows.length === 0 ? {} : { findings: rows };
}

function synthLayer(
  member: WorkspaceMember,
  id: string,
  failed: boolean,
  findings: readonly Finding[],
): LayerReport {
  const verdict = synthVerdict(id, failed);
  const own = synthFindings(id, failed, findings);
  return {
    id,
    gate: gateOf(id),
    tier: 1,
    required: requiredOf(member, id),
    verdict,
    ...synthReason(verdict),
    findings: own,
    metrics: malformedHygieneMetrics(id, own),
    artifacts: [],
    duration_ms: 0,
  };
}

function countsOf(layers: readonly LayerReport[]): RanReport["counts"] {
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

/** Synthesizes a valid failing member report when the one root install fails. */
export function synthReport(
  member: WorkspaceMember,
  reason: string,
  options: GateOptions,
): RanReport {
  const findings = installFinding(reason);
  const layers = GATE_ENTRIES.map(([id]) => synthLayer(member, id, true, findings));
  return {
    report_version: REPORT_VERSION,
    protocol: member.config.protocol,
    package: member.config.package,
    class: member.config.class,
    enforce: member.config.enforce,
    enforced: member.config.enforce !== "advisory",
    base: options.base ?? member.gateConfig.base ?? "origin/main",
    max_tier: options.maxTier,
    only: options.only ?? null,
    keep_going: options.keepGoing,
    subject: { package: member.package, root: member.root },
    run: { sha: null, bun: null, node: null, tools: {}, seed: null },
    passed: false,
    crap_scope: "diff",
    exit_code: 1,
    counts: countsOf(layers),
    problems: [],
    layers,
  };
}

function exitText(result: ExecResult): string {
  const code = result.code === null ? "no exit code" : String(result.code);
  return `exit ${code}`;
}

function installDetail(result: ExecResult): string {
  const stderr = result.stderr.trim();
  return stderr === "" ? result.stdout.trim() : stderr;
}

export function installReason(result: ExecResult): string {
  if (result.failure !== undefined) return result.failure;
  const detail = installDetail(result);
  return detail === "" ? exitText(result) : `${exitText(result)}: ${detail}`;
}
