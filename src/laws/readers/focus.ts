import { judgeFocus } from "../../layers/focus/judge.ts";
import { isReport } from "../../layers/focus/report.ts";
import { parseJson, readOutput } from "../../layers/hygiene/tooling.ts";
import { notEvaluated, readingOf } from "./reading.ts";
import type { FocusReading } from "../../layers/focus/judge.ts";
import type { LawEntry, LawReader, LawReading, ReadInput } from "./types.ts";
const MISSING = "the render-report artifact of gate 6 is missing or is not a report the rig wrote";
/** A pass keeps the measurement the reader noted; a refusal goes through `readingOf`, which a ratchet may hold. */
function readingOfPass(law: LawEntry, judged: FocusReading): LawReading {
  return {
    law: law.id,
    verdict: "pass",
    findings: [],
    ...(judged.note === undefined ? {} : { note: judged.note }),
  };
}
function readingOfJudged(law: LawEntry, judged: FocusReading, held: boolean): LawReading {
  if (judged.verdict === "not-evaluated") {
    return notEvaluated(law, judged.reason ?? "the render report could not be judged");
  }
  return judged.verdict === "pass"
    ? readingOfPass(law, judged)
    : readingOf(law, judged.findings, held);
}
/** One law's reading of the report: no report is not evaluated, never a pass. */
function readingFor(law: LawEntry, text: string | undefined, held: boolean): LawReading {
  const parsed = parseJson(text);
  return isReport(parsed)
    ? readingOfJudged(law, judgeFocus(parsed), held)
    : notEvaluated(law, MISSING);
}
/** W-45's reader: the focus walk of each rendered cell in the rig's report. */
export const focusReader: LawReader = (input: ReadInput): Promise<readonly LawReading[]> => {
  const path = input.ctx.artifacts.get("render-report");
  const text = path === undefined ? undefined : readOutput(path);
  return Promise.resolve(input.laws.map((law) => readingFor(law, text, input.held)));
};
