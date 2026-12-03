import { readReport } from "./report.ts";
import { notEvaluated, readingOf } from "../../laws/readers/reading.ts";
import type { RawFinding } from "../../report/findings.ts";
import type { LawEntry, LawReading, ReadInput } from "../../laws/readers/types.ts";
/** The artifact a custom layer writes its report to, as the laws layer names it: `<id>/report`. */
export const reportArtifact = (id: string): string => `${id}/report`;
/** The findings a law's rules name, from the report a custom layer wrote. */
const named = (findings: readonly RawFinding[], law: LawEntry): readonly RawFinding[] =>
  findings.filter((finding) =>
    law.rules.some((rule) => rule.tool === finding.tool && rule.name === finding.rule),
  );
/** The reports the law's tools left, in the order their rules name them. */
const reportsOf = (input: ReadInput, law: LawEntry): readonly string[] =>
  law.rules.flatMap((rule) => {
    const path = input.ctx.artifacts.get(reportArtifact(rule.tool));
    return path === undefined ? [] : [path];
  });
/** The first report the law's tools left, or the reason there is none: a law with no report is unjudged. */
function reportFor(
  input: ReadInput,
  law: LawEntry,
):
  | { readonly ok: true; readonly findings: readonly RawFinding[] }
  | { readonly ok: false; readonly reason: string } {
  const first = reportsOf(input, law)[0];
  if (first === undefined) {
    return { ok: false, reason: `the report a custom layer wrote for ${law.id} is missing` };
  }
  return readReport(first);
}
/** The finding(s) that break the law, if any: anything that is not a pass. */
const breaksOf = (found: readonly RawFinding[]): readonly RawFinding[] =>
  found.filter((finding) => finding.verdict !== "pass");
/** A pass that names what it read, so a pass is never a bare word. */
const passed = (law: LawEntry, found: readonly RawFinding[]): LawReading => ({
  law: law.id,
  verdict: "pass",
  findings: [],
  note: `${String(found.length)} finding(s), none of them a break`,
});
/** A law whose report names it: a break refuses, and a report with no break passes. */
function fromFound(input: ReadInput, law: LawEntry, found: readonly RawFinding[]): LawReading {
  const breaking = breaksOf(found);
  return breaking.length > 0 ? readingOf(law, breaking, input.held) : passed(law, found);
}
/** One law's reading: a report with no rule of the law in it is unjudged, never a pass. */
function judgedFrom(input: ReadInput, law: LawEntry, findings: readonly RawFinding[]): LawReading {
  const found = named(findings, law);
  if (found.length === 0)
    return notEvaluated(law, `no finding in the report names a rule of ${law.id}`);
  return fromFound(input, law, found);
}
function readingFor(input: ReadInput, law: LawEntry): LawReading {
  const report = reportFor(input, law);
  return report.ok ? judgedFrom(input, law, report.findings) : notEvaluated(law, report.reason);
}
/**
 * A delegate's findings, read as a law: the same reader interface a built-in uses, over the artifact the custom layer
 * left, so a delegate is judged by the same fixtures and the same aggregation as the tool it stands in for.
 */
export function delegateReader(input: ReadInput): Promise<readonly LawReading[]> {
  return Promise.resolve(input.laws.map((law) => readingFor(input, law)));
}
