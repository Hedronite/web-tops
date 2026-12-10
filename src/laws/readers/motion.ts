import { judgeMotion } from "../../layers/motion/judge.ts";
import { isReport } from "../../layers/motion/report.ts";
import { parseJson, readOutput } from "../../layers/hygiene/tooling.ts";
import { notEvaluated, readingOf } from "./reading.ts";
import type { MotionReading } from "../../layers/motion/judge.ts";
import type { LawEntry, LawReader, LawReading, ReadInput } from "./types.ts";
const MISSING = "the render-report artifact of gate 6 is missing or is not a report the rig wrote";
/** A pass keeps the measurement the reader noted; a refusal goes through `readingOf`, which a ratchet may hold. */
function readingOfJudged(law: LawEntry, judged: MotionReading, held: boolean): LawReading {
  if (judged.verdict === "not-evaluated") return notEvaluated(law, judged.reason);
  if (judged.verdict === "pass")
    return { law: law.id, verdict: "pass", findings: [], note: judged.note };
  return readingOf(law, judged.findings, held);
}
/** One law's reading of the report: no report is not evaluated, never a pass. */
function readingFor(law: LawEntry, text: string | undefined, held: boolean): LawReading {
  const parsed = parseJson(text);
  return isReport(parsed)
    ? readingOfJudged(law, judgeMotion(parsed), held)
    : notEvaluated(law, MISSING);
}
/** W-43's reader: the motion window of each cell the rig rendered with reduce emulated. */
export const motionReader: LawReader = (input: ReadInput): Promise<readonly LawReading[]> => {
  const path = input.ctx.artifacts.get("render-report");
  const text = path === undefined ? undefined : readOutput(path);
  return Promise.resolve(input.laws.map((law) => readingFor(law, text, input.held)));
};
