import { judgeReflow } from "../../layers/reflow/judge.ts";
import { isReport } from "../../layers/reflow/report.ts";
import { parseJson, readOutput } from "../../layers/hygiene/tooling.ts";
import { notEvaluated, readingOf } from "./reading.ts";
import type { ReflowReading } from "../../layers/reflow/judge.ts";
import type { LawEntry, LawReader, LawReading, ReadInput } from "./types.ts";
const MISSING = "the render-report artifact of gate 6 is missing or is not a report the rig wrote";
/** A pass keeps the exemptions the rig named; a refusal goes through `readingOf`, which a ratchet may hold. */
function readingOfPass(law: LawEntry, judged: ReflowReading): LawReading {
  return {
    law: law.id,
    verdict: "pass",
    findings: [],
    ...(judged.note === undefined ? {} : { note: judged.note }),
  };
}
function readingOfJudged(law: LawEntry, judged: ReflowReading, held: boolean): LawReading {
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
    ? readingOfJudged(law, judgeReflow(parsed), held)
    : notEvaluated(law, MISSING);
}
/** W-46's reader: the reflow of every 320 CSS px cell in the render rig's report. */
export const reflowReader: LawReader = (input: ReadInput): Promise<readonly LawReading[]> => {
  const path = input.ctx.artifacts.get("render-report");
  const text = path === undefined ? undefined : readOutput(path);
  return Promise.resolve(input.laws.map((law) => readingFor(law, text, input.held)));
};
