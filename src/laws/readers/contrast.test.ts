import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { contrastReader } from "./contrast.ts";
import { inputFor, lawOf } from "./testkit.ts";
import type { LawEntry, LawReading } from "./types.ts";
const made: string[] = [];
afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const w42: LawEntry = lawOf("W-42", [{ tool: "contrast", name: "contrast" }]);
function artifact(body: string): Record<string, string> {
  const dir = mkdtempSync(join(tmpdir(), "wt-contrast-"));
  made.push(dir);
  const path = join(dir, "report.json");
  writeFileSync(path, body);
  return { "render-report": path };
}
const traced = (foreground: string, background: string): string =>
  JSON.stringify({
    version: 1,
    cells: [
      {
        route: "/",
        width: 1280,
        status: 200,
        agreed: true,
        contrast: {
          mode: "render",
          pairs: [
            {
              theme: "dark",
              route: "/",
              selector: "p.note",
              kind: "text",
              foreground,
              background,
              large: false,
            },
          ],
          unattributed: [],
        },
      },
    ],
  });
async function read(artifacts: Record<string, string>): Promise<LawReading> {
  const first = (await contrastReader(inputFor([w42], { artifacts })))[0];
  if (first === undefined) throw new Error("the reader answered nothing");
  return first;
}
describe("W-42's reader", () => {
  it("refuses a pair under its threshold, and passes one above it with the mode in the note", async () => {
    const failing = await read(artifact(traced("rgb(214, 214, 214)", "rgb(255, 255, 255)")));
    expect(failing.verdict).toBe("refuse");
    expect(failing.findings[0]?.message).toContain("under 4.5:1");
    const passing = await read(artifact(traced("rgb(0, 0, 0)", "rgb(255, 255, 255)")));
    expect(passing.verdict).toBe("pass");
    expect(passing.note).toContain("render trace");
  });
  it("is not evaluated without the report, and never a pass", async () => {
    const missing = await read({});
    expect(missing.verdict).toBe("not-evaluated");
    expect(missing.verdict === "not-evaluated" ? missing.reason : "").toContain("render-report");
  });
});
