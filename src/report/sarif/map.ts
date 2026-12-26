import type { Finding } from "../types.ts";
import { sanitizeUri, scrubText } from "./uri.ts";

export type SarifLevel = "error" | "warning";

export interface SarifRule {
  readonly id: string;
  readonly name: string;
  readonly shortDescription: { readonly text: string };
}

export interface SarifRegion {
  readonly startLine: number;
}

export interface SarifLocation {
  readonly physicalLocation: {
    readonly artifactLocation: { readonly uri: string };
    readonly region?: SarifRegion;
  };
}

export interface SarifResult {
  readonly ruleId: string;
  readonly level: SarifLevel;
  readonly message: { readonly text: string };
  readonly partialFingerprints: { readonly "webtops/v1": string };
  readonly locations?: readonly SarifLocation[];
}

export interface SarifDriver {
  readonly name: string;
  readonly version: string;
  readonly informationUri: string;
  readonly rules: readonly SarifRule[];
}

export interface SarifRun {
  readonly tool: { readonly driver: SarifDriver };
  readonly results: readonly SarifResult[];
}

export interface SarifLog {
  readonly version: "2.1.0";
  readonly $schema: "https://json.schemastore.org/sarif-2.1.0.json";
  readonly runs: readonly SarifRun[];
}

/** A finding paired with its workspace member root when hydrated from a member report. */
export interface ScopedFinding {
  readonly finding: Finding;
  readonly memberRoot?: string;
}

const ERROR_VERDICTS = new Set<string>(["fail", "refuse", "ack-missing", "not-run"]);

/** Maps a finding verdict to a SARIF level, or undefined to omit passing/skipped findings. */
export function sarifLevel(finding: Finding): SarifLevel | undefined {
  if (ERROR_VERDICTS.has(finding.verdict)) return "error";
  if (finding.verdict === "not-evaluated") {
    return finding.required === true ? "error" : "warning";
  }
  return undefined;
}

/** Stable rule identifier: mapped law id when present, otherwise `<tool>/<rule>`. */
export function ruleIdOf(finding: Finding): string {
  return finding.law ?? `${finding.tool}/${finding.rule}`;
}

function validLine(line: number | null): number | undefined {
  return typeof line === "number" && Number.isInteger(line) && line >= 1 ? line : undefined;
}

function locationOf(finding: Finding, memberRoot?: string): readonly SarifLocation[] | undefined {
  const uri = sanitizeUri(finding.file, memberRoot);
  if (uri === undefined) return undefined;
  const startLine = validLine(finding.line);
  return [
    {
      physicalLocation: {
        artifactLocation: { uri },
        ...(startLine === undefined ? {} : { region: { startLine } }),
      },
    },
  ];
}

function fingerprintOf(finding: Finding, memberRoot?: string): string {
  if (memberRoot === undefined || memberRoot === ".") return finding.fingerprint;
  return `${memberRoot}:${finding.fingerprint}`;
}

/** Converts one scoped finding into a SARIF result, or undefined when omitted. */
export function toSarifResult(scoped: ScopedFinding): SarifResult | undefined {
  const level = sarifLevel(scoped.finding);
  if (level === undefined) return undefined;
  const locations = locationOf(scoped.finding, scoped.memberRoot);
  return {
    ruleId: ruleIdOf(scoped.finding),
    level,
    message: { text: scrubText(scoped.finding.message) },
    partialFingerprints: { "webtops/v1": fingerprintOf(scoped.finding, scoped.memberRoot) },
    ...(locations === undefined ? {} : { locations }),
  };
}

/** Collects deduplicated, deterministically sorted SARIF rule descriptors from results. */
export function toSarifRules(results: readonly SarifResult[]): readonly SarifRule[] {
  const ids = [...new Set(results.map((result) => result.ruleId))].sort((a, b) =>
    a.localeCompare(b),
  );
  return ids.map((id) => ({ id, name: id, shortDescription: { text: id } }));
}
