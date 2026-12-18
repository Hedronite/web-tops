import { isAbsolute, resolve } from "node:path";
import type { CustomLayer } from "../../config/types.ts";
import type { RawFinding } from "../../report/findings.ts";
import type { Layer, LayerContext, LayerResult } from "../../gate/types.ts";
import { readReport, verdictOf, type CustomReport } from "./report.ts";
const ALL_LAUNCH_CLASSES = [
  "ts-library",
  "ui-components",
  "astro-site",
  "web-app",
  "node-service",
  "cli",
  "workspace-root",
];
/** A command as the kit runs it: its binary, then the rest split on runs of whitespace, never through a shell. */
function splitCommand(command: string): {
  readonly binary: string;
  readonly args: readonly string[];
} {
  const trimmed = command.trim();
  const at = trimmed.search(/\s/u);
  if (at === -1) return { binary: trimmed, args: [] };
  const rest = trimmed.slice(at + 1).trim();
  return { binary: trimmed.slice(0, at), args: rest.split(/\s+/u) };
}
const refusal = (id: string, message: string): RawFinding => ({
  tool: "webtops",
  rule: `custom/${id}`,
  verdict: "refuse",
  message,
});
/** Why a run judged nothing: its tool was missing, it ran too long, or it exited with a code. */
function whyOf(result: { readonly code: number | null; readonly failure?: string }): string {
  if (result.failure === "tool-missing") return "its tool is not installed";
  if (result.failure === "tool-timeout") return "it ran past its time budget";
  return `it exited ${String(result.code)}`;
}
/** The last non-blank line of a run's stderr, trimmed, so a finding carries the reason the tool gave. */
const tailOf = (stderr: string): string =>
  stderr
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .at(-1) ?? "";
/** A run that could not start, or ended non-zero, refuses: a review script that failed judged nothing. */
function failedRun(
  id: string,
  result: { readonly code: number | null; readonly stderr: string; readonly failure?: string },
): RawFinding {
  const tail = tailOf(result.stderr);
  const why = whyOf(result);
  return refusal(id, `${id} judged nothing: ${why}${tail === "" ? "" : ` (${tail})`}`);
}
/** The path the report is read from: the item's own, resolved against the project's root. */
const reportPath = (context: LayerContext, path: string): string =>
  isAbsolute(path) ? path : resolve(context.cwd, path);
/**
 * A custom layer (WEB_TOPS.md section 7): its command runs under the rules every built-in layer runs under, and its
 * report is read as the findings schema. A missing tool, an empty report and a non-zero exit refuse; a report the kit
 * cannot map is not-run, never a pass.
 */

/** A report the kit will not treat as findings: empty ones refuse; unmapped schema ones are not-run. */
function reportFailure(
  id: string,
  report: Extract<CustomReport, { readonly ok: false }>,
): LayerResult {
  if (report.empty) {
    return { verdict: "refuse", findings: [refusal(id, report.reason)], artifacts: {} };
  }
  return {
    verdict: "not-run",
    reason: `${id}: ${report.reason}`,
    findings: [],
    artifacts: {},
  };
}

async function runCustomLayer(context: LayerContext, item: CustomLayer): Promise<LayerResult> {
  const { binary, args } = splitCommand(item.command);
  const result = await context.exec(binary, args, { cwd: context.cwd, env: context.env });
  if (result.failure !== undefined || result.code !== 0) {
    return { verdict: "refuse", findings: [failedRun(item.id, result)], artifacts: {} };
  }
  const path = reportPath(context, item.report);
  const report = readReport(path);
  if (!report.ok) {
    return reportFailure(item.id, report);
  }
  const findings = report.findings;
  const verdict = verdictOf(findings);
  return { verdict, findings, artifacts: { report: path } };
}

export function customLayer(item: CustomLayer): Layer {
  return {
    id: item.id,
    gate: 6,
    tier: item.tier,
    classes: ALL_LAUNCH_CLASSES,
    requires: [],
    produces: ["report"],
    consumes: [],
    run: async (context: LayerContext): Promise<LayerResult> => runCustomLayer(context, item),
  };
}
