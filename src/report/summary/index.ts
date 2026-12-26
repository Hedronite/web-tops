import { ruleIdOf, sarifLevel, type ScopedFinding } from "../sarif/map.ts";
import { sanitizeUri } from "../sarif/uri.ts";
import type { Report } from "../types.ts";
import {
  cell,
  headingLine,
  lawsSection,
  layersSection,
  membersSection,
  metadataLine,
  validLine,
} from "./sections.ts";

const MAX_FINDINGS = 25;

interface SummaryFinding {
  readonly verdict: string;
  readonly severityRank: number;
  readonly ruleId: string;
  readonly uri: string;
  readonly line: number;
  readonly location: string;
  readonly message: string;
}

function locationOf(file: string | null, line: number | null, memberRoot?: string): string {
  const uri = sanitizeUri(file, memberRoot);
  if (uri === undefined) return "-";
  const valid = validLine(line);
  return valid === undefined ? uri : `${uri}:${String(valid)}`;
}

function defaultScoped(report: Report): readonly ScopedFinding[] {
  return report.layers.flatMap((layer) => layer.findings.map((finding) => ({ finding })));
}

const severityRankOf = (level: "error" | "warning"): number => (level === "error" ? 0 : 1);

function toSummaryFinding(item: ScopedFinding): SummaryFinding | undefined {
  const level = sarifLevel(item.finding);
  if (level === undefined) return undefined;
  const uri = sanitizeUri(item.finding.file, item.memberRoot) ?? "";
  return {
    verdict: item.finding.verdict,
    severityRank: severityRankOf(level),
    ruleId: ruleIdOf(item.finding),
    uri,
    line: validLine(item.finding.line) ?? 0,
    location: locationOf(item.finding.file, item.finding.line, item.memberRoot),
    message: cell(item.finding.message),
  };
}

function compareFindings(left: SummaryFinding, right: SummaryFinding): number {
  return (
    left.severityRank - right.severityRank ||
    left.uri.localeCompare(right.uri) ||
    left.line - right.line ||
    left.ruleId.localeCompare(right.ruleId)
  );
}

function findingsSection(report: Report, scoped?: readonly ScopedFinding[]): string | undefined {
  const items = (scoped ?? defaultScoped(report)).flatMap((item) => {
    const mapped = toSummaryFinding(item);
    return mapped === undefined ? [] : [mapped];
  });
  if (items.length === 0) return undefined;
  const sorted = [...items].sort(compareFindings);
  const shown = sorted.slice(0, MAX_FINDINGS);
  const rows = shown.map(
    (item) =>
      `| ${item.verdict} | ${cell(item.ruleId)} | ${cell(item.location)} | ${item.message} |`,
  );
  const overflow = sorted.length - shown.length;
  const tail = overflow > 0 ? [`\n...and ${String(overflow)} more`] : [];
  return [
    "### Findings",
    "",
    "| Verdict | Rule / Law | Location | Message |",
    "| --- | --- | --- | --- |",
    ...rows,
    ...tail,
  ].join("\n");
}

/** Renders a gate report (or hydrated workspace member findings) as a GitHub Actions Markdown step summary. */
export function renderSummary(report: Report, scoped?: readonly ScopedFinding[]): string {
  const parts = [
    headingLine(report),
    metadataLine(report),
    lawsSection(report),
    layersSection(report),
    membersSection(report),
    findingsSection(report, scoped),
  ].filter((part): part is string => part !== undefined);
  return `${parts.join("\n\n")}\n`;
}
