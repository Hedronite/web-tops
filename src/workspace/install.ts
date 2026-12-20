import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  LAYER_IDS,
  REPORT_VERSION,
  type BuiltInLayerId,
  type Finding,
  type LayerReport,
  type Verdict,
} from "../config/report.ts";
import type { ExecResult, GateOptions } from "../gate/types.ts";
import { profileFor } from "../config/profiles.ts";
import { requiredLayers } from "../config/required.ts";
import type { RawFinding } from "../report/findings.ts";
import { completeFindings } from "../report/findings.ts";
import type { RanReport } from "../gate/runner.ts";
import type { WorkspaceMember } from "./types.ts";

export const INSTALL_REASON = "workspace-root installs once at root";
export const STOPPED = "stopped: install failed";

/** Writes the root conductor's frozen-install result for W-40 and member laws, returning its path. */
export function writeWorkspaceInstall(rootDir: string, code: number | null): string {
  const directory = join(rootDir, ".web-tops", "out", "workspace");
  mkdirSync(directory, { recursive: true });
  const path = join(directory, "install.json");
  writeFileSync(path, `${JSON.stringify({ command: "bun install --frozen-lockfile", code })}\n`);
  return path;
}

const GATE_ENTRIES: readonly (readonly [string, LayerReport["gate"]])[] = [
  ["hygiene", 1],
  ["tests", 2],
  ["coverage", 3],
  ["crap", 4],
  ["mutation", 5],
  ["build-output", 6],
];
const GATES: ReadonlyMap<string, LayerReport["gate"]> = new Map(GATE_ENTRIES);

function gateOf(id: string): LayerReport["gate"] {
  return GATES.get(id) ?? "laws";
}

function requiredOf(member: WorkspaceMember, id: BuiltInLayerId): boolean {
  const profile = profileFor(member.config.class);
  return profile !== undefined && requiredLayers(profile).includes(id);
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

function synthVerdict(id: string): Verdict {
  return id === "hygiene" ? "fail" : "not-run";
}

function synthFindings(id: string, findings: readonly Finding[]): readonly Finding[] {
  return id === "hygiene" ? findings : [];
}

function synthReason(verdict: Verdict): { reason?: string } {
  return verdict === "not-run" ? { reason: STOPPED } : {};
}

function synthLayer(
  member: WorkspaceMember,
  id: BuiltInLayerId,
  findings: readonly Finding[],
): LayerReport {
  const verdict = synthVerdict(id);
  const own = synthFindings(id, findings);
  return {
    id,
    gate: gateOf(id),
    tier: 1,
    required: requiredOf(member, id),
    verdict,
    ...synthReason(verdict),
    findings: own,
    metrics: {},
    artifacts: [],
    duration_ms: 0,
  };
}

/** Synthesizes a valid failing member report when the one root install fails. */
export function synthReport(
  member: WorkspaceMember,
  reason: string,
  options: GateOptions,
): RanReport {
  const findings = installFinding(reason);
  const layers = LAYER_IDS.map((id) => synthLayer(member, id, findings));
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
    counts: {
      in_range: layers.length,
      ran: 1,
      failed: layers.length,
      not_evaluated: 0,
      required_not_evaluated: 0,
    },
    problems: [],
    layers,
  };
}

/** Writes a truthful skipped report for a member left untouched by `--changed`. */
export function synthSkippedReport(
  member: WorkspaceMember,
  base: string,
  options: GateOptions,
): RanReport {
  const reason = `no files changed since ${base}`;
  const layers = LAYER_IDS.map((id): LayerReport => ({
    id,
    gate: gateOf(id),
    tier: 1,
    required: requiredOf(member, id),
    verdict: "skip",
    reason,
    findings: [],
    metrics: {},
    artifacts: [],
    duration_ms: 0,
  }));
  return {
    report_version: REPORT_VERSION,
    protocol: member.config.protocol,
    package: member.config.package,
    class: member.config.class,
    enforce: member.config.enforce,
    enforced: member.config.enforce !== "advisory",
    base,
    max_tier: options.maxTier,
    only: options.only ?? null,
    keep_going: options.keepGoing,
    subject: { package: member.package, root: member.root },
    run: { sha: null, bun: null, node: null, tools: {}, seed: null },
    passed: true,
    crap_scope: "diff",
    exit_code: 0,
    counts: { in_range: 0, ran: 0, failed: 0, not_evaluated: 0, required_not_evaluated: 0 },
    problems: [],
    layers,
    skipped: true,
    skip_reason: reason,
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
