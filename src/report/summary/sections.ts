import { scrubText } from "../sarif/uri.ts";
import { endsRun, type Report, type ReportLayer } from "../types.ts";

/** Escapes Markdown table pipes, collapses line breaks, trims, and redacts local absolute paths. */
export function cell(text: string): string {
  return scrubText(text)
    .replaceAll("\r\n", " ")
    .replaceAll("\n", " ")
    .replaceAll("\r", " ")
    .replaceAll("|", "\\|")
    .trim();
}

export function validLine(line: number | null): number | undefined {
  return typeof line === "number" && Number.isInteger(line) && line >= 1 ? line : undefined;
}

function failLabel(exitCode: Report["exit_code"]): string {
  return exitCode === undefined ? "FAIL" : `FAIL (exit ${String(exitCode)})`;
}

export function headingLine(report: Report): string {
  const status = report.passed ? "PASS" : failLabel(report.exit_code);
  const unenforced = report.enforced ? "" : ` (not enforced: ${report.enforce})`;
  return `## Web-TOPS Gate — ${status}${unenforced}`;
}

export function metadataLine(report: Report): string {
  const { in_range, ran, failed, not_evaluated } = report.counts;
  return [
    `Package: \`${cell(report.subject.package)}\``,
    `Class: \`${report.class}\``,
    `Protocol: \`${report.protocol}\``,
    `Enforce: \`${report.enforce}\``,
    `Layers: ${String(in_range)} in range, ${String(ran)} ran, ${String(failed)} failed, ${String(not_evaluated)} not-evaluated`,
  ].join(" · ");
}

export function lawsSection(report: Report): string | undefined {
  if (report.laws === undefined) return undefined;
  return `Laws: **${String(report.laws.judged)} of ${String(report.laws.of)} judged** (${report.laws.class})`;
}

function layerRow(layer: ReportLayer): string {
  const required = layer.required ? "yes" : "no";
  return `| ${cell(layer.id)} | ${String(layer.gate)} | ${layer.verdict} | ${required} | ${String(layer.findings.length)} |`;
}

export function layersSection(report: Report): string {
  const rows = report.layers.map(layerRow);
  return [
    "| Layer | Gate | Verdict | Required | Findings |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}

function memberResult(member: NonNullable<Report["members"]>[number]): string {
  if (member.skipped === true) return "skip";
  return member.passed ? "pass" : `fail (exit ${String(member.exit_code)})`;
}

function memberEnding(member: NonNullable<Report["members"]>[number]): string {
  const ending = member.layers.filter((layer) => endsRun(layer.verdict, layer.required));
  return ending.length === 0 ? "-" : ending.map((layer) => cell(layer.id)).join(", ");
}

export function membersSection(report: Report): string | undefined {
  const members = report.members;
  if (members === undefined) return undefined;
  const rows = members.map(
    (member) =>
      `| ${cell(member.root)} | ${cell(member.package)} | ${member.class} | ${memberResult(member)} | ${memberEnding(member)} |`,
  );
  return [
    "### Members",
    "",
    "| Root | Package | Class | Result | Ending layers |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}
