import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { reflowReader } from "./reflow.ts";
import { inputFor, lawOf } from "./testkit.ts";
import type { LawReading } from "./types.ts";
const made: string[] = [];
afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const w46 = lawOf("W-46", [{ tool: "reflow", name: "no-horizontal-scroll" }]);
const facts = (
  scrollWidth: number,
  overflow: readonly Record<string, unknown>[],
): Record<string, unknown> => ({
  settled: true,
  scrollWidth,
  clientWidth: 320,
  overflow,
});
const reportBody = (leaves: readonly unknown[]): string =>
  JSON.stringify({
    version: 1,
    exempt: [{ selector: "table", reason: "a data table may scroll sideways" }],
    cells: [
      {
        route: "/pricing/",
        width: 320,
        height: 900,
        reducedMotion: false,
        theme: null,
        status: 200,
        agreed: true,
        renders: [leaves[0], leaves[0]],
      },
    ],
  });
function artifact(body: string): Record<string, string> {
  const dir = mkdtempSync(join(tmpdir(), "wt-reflow-"));
  made.push(dir);
  const path = join(dir, "report.json");
  writeFileSync(path, body);
  return { "render-report": path };
}
async function readOne(body: string | undefined, held = false): Promise<LawReading> {
  const artifacts = body === undefined ? {} : artifact(body);
  const [reading] = await reflowReader(inputFor([w46], { artifacts, held }));
  if (reading === undefined) throw new Error("expected a reading");
  return reading;
}
describe("G2 W-46's reader", () => {
  it("refuses a 320 px cell that scrolls, at the element that makes it scroll", async () => {
    const reading = await readOne(
      reportBody([facts(420, [{ selector: "div.gallery", right: 420, width: 400, exempt: null }])]),
    );
    expect(reading.verdict).toBe("refuse");
    expect(reading.findings).toEqual([
      {
        tool: "webtops",
        rule: "no-horizontal-scroll",
        verdict: "refuse",
        message: "/pricing/ at 320 CSS px: div.gallery reaches 420 px (100 px past the viewport)",
      },
    ]);
  });
  it("passes through an exempt table, naming it and its reason", async () => {
    const reading = await readOne(
      reportBody([
        facts(420, [{ selector: "table#prices", right: 420, width: 400, exempt: "table" }]),
      ]),
    );
    expect(reading.verdict).toBe("pass");
    expect(reading.note).toBe(
      "exempt at 320 CSS px: /pricing/: table#prices as table (a data table may scroll sideways)",
    );
  });
  it("is not evaluated without the artifact, with one that is not the rig's report, and under a ratchet holds a break", async () => {
    expect(await readOne(undefined)).toMatchObject({
      verdict: "not-evaluated",
      reason: "the render-report artifact of gate 6 is missing or is not a report the rig wrote",
    });
    expect(await readOne('{"version":1}')).toMatchObject({ verdict: "not-evaluated" });
    const held = await readOne(
      reportBody([facts(420, [{ selector: "div.gallery", right: 420, width: 400, exempt: null }])]),
      true,
    );
    expect(held).toMatchObject({ verdict: "pass", note: "1 held by the baseline" });
  });
});
