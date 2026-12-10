import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { focusReader } from "./focus.ts";
import { inputFor, lawOf } from "./testkit.ts";
import type { LawReading } from "./types.ts";
const made: string[] = [];
afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const w45 = lawOf("W-45", [{ tool: "focus", name: "visible-focus" }]);
function artifact(body: string): Record<string, string> {
  const dir = mkdtempSync(join(tmpdir(), "wt-focus-"));
  made.push(dir);
  const path = join(dir, "report.json");
  writeFileSync(path, body);
  return { "render-report": path };
}
const walked = (pixels: number): string =>
  JSON.stringify({
    version: 1,
    exempt: [],
    cells: [
      {
        route: "/",
        width: 1280,
        status: 200,
        agreed: true,
        focus: {
          returned: true,
          trap: false,
          tabs: 1,
          first: "a#home",
          elements: [
            { selector: "a#home", pixels, outline: "auto 1px", boxShadow: "none", index: 0 },
          ],
        },
      },
    ],
  });
async function readOne(body: string | undefined, held = false): Promise<LawReading> {
  const artifacts = body === undefined ? {} : artifact(body);
  const [reading] = await focusReader(inputFor([w45], { artifacts, held }));
  if (reading === undefined) throw new Error("expected a reading");
  return reading;
}
describe("G3 W-45's reader", () => {
  it("refuses an element that does not change on focus, at its selector", async () => {
    const reading = await readOne(walked(0));
    expect(reading.verdict).toBe("refuse");
    expect(reading.findings).toEqual([
      {
        tool: "webtops",
        rule: "visible-focus",
        verdict: "refuse",
        message:
          "/ at 1280 CSS px: a#home shows no visible focus indicator (0 px changed; computed outline auto 1px, box-shadow none)",
      },
    ]);
  });
  it("passes a walk where every element changed, and says how little", async () => {
    const reading = await readOne(walked(120));
    expect(reading.verdict).toBe("pass");
    expect(reading.note).toBe("1 keyboard-reachable element(s), the least indicator 120 px");
  });
  it("is not evaluated when the walk trapped, with the walk's own reason", async () => {
    const trapped = JSON.stringify({
      version: 1,
      exempt: [],
      cells: [
        {
          route: "/",
          width: 1280,
          status: 200,
          agreed: true,
          focus: {
            returned: false,
            trap: true,
            tabs: 1,
            first: "a#home",
            trapAt: "button#go",
            elements: [],
          },
        },
      ],
    });
    const reading = await readOne(trapped);
    expect(reading.verdict).toBe("not-evaluated");
    expect(reading.reason).toBe(
      "/ at 1280 CSS px: focus stayed on button#go across two tabs, so the tab order was not walked",
    );
  });
  it("is not evaluated without the artifact, with one that is not the rig's report, and holds a break under a ratchet", async () => {
    expect(await readOne(undefined)).toMatchObject({
      verdict: "not-evaluated",
      reason: "the render-report artifact of gate 6 is missing or is not a report the rig wrote",
    });
    expect(await readOne('{"version":1}')).toMatchObject({ verdict: "not-evaluated" });
    expect(await readOne(walked(0), true)).toMatchObject({
      verdict: "pass",
      note: "1 held by the baseline",
    });
  });
});
