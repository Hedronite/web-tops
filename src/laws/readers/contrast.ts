import { judgeContrast } from "../../layers/contrast/judge.ts";
import { isReport } from "../../layers/contrast/report.ts";
import { parseJson, readOutput } from "../../layers/hygiene/tooling.ts";
import { notEvaluated, readingOf } from "./reading.ts";
import type { ContrastReading } from "../../layers/contrast/judge.ts";
import type { LawEntry, LawReader, LawReading, ReadInput } from "./types.ts";
const MISSING = "the render-report artifact of gate 6 is missing or is not a report the rig wrote";
/** A pass keeps the mode and the count; a refusal goes through `readingOf`, which a ratchet may hold. */
function readingOfJudged(law: LawEntry, judged: ContrastReading, held: boolean): LawReading {
  if (judged.verdict === "not-evaluated") return notEvaluated(law, judged.reason);
  if (judged.verdict === "pass")
    return { law: law.id, verdict: "pass", findings: [], note: judged.note };
  return readingOf(law, judged.findings, held);
}
/** W-42's reader: the token-pair trace of every cell the rig measured. */
export const contrastReader: LawReader = (input: ReadInput): Promise<readonly LawReading[]> => {
  const path = input.ctx.artifacts.get("render-report");
  const text = path === undefined ? undefined : readOutput(path);
  return Promise.resolve(
    input.laws.map((law) => {
      const parsed = parseJson(text);
      return isReport(parsed)
        ? readingOfJudged(law, judgeContrast(parsed), input.held)
        : notEvaluated(law, MISSING);
    }),
  );
};
