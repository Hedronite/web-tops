import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { motionReader } from "./motion.ts";
import { inputFor, lawOf } from "./testkit.ts";
import type { LawEntry, LawReading } from "./types.ts";
const made: string[] = [];
afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const w43: LawEntry = lawOf("W-43", [{ tool: "motion", name: "motion" }]);
function artifact(body: string): Record<string, string> {
  const dir = mkdtempSync(join(tmpdir(), "wt-motion-"));
  made.push(dir);
  const path = join(dir, "report.json");
  writeFileSync(path, body);
  return { "render-report": path };
}
const watched = (changed: boolean): string =>
  JSON.stringify({
    version: 1,
    cells: [
      {
        route: "/",
        width: 1280,
        status: 200,
        agreed: true,
        reducedMotion: true,
        motion: {
          windowMs: 2000,
          animations: [],
          raf: 0,
          pageChanged: changed,
          samples: 11,
          regions: changed ? [{ selector: "canvas#hero", changed: true, allow: null }] : [],
          runningAtEnd: false,
          unmatchedAllow: [],
          activity: [],
          media: [
            {
              selector: "canvas#hero",
              kind: "canvas",
              backend: "webgl",
              adapter: null,
              painted: true,
              changed,
              allow: null,
            },
          ],
        },
      },
    ],
  });
async function read(artifacts: Record<string, string>): Promise<LawReading> {
  const first = (await motionReader(inputFor([w43], { artifacts })))[0];
  if (first === undefined) throw new Error("the reader answered nothing");
  return first;
}
describe("W-43's reader", () => {
  it("refuses the report of a cell whose canvas moved, and passes one that stayed still", async () => {
    const moved = await read(artifact(watched(true)));
    expect(moved.verdict).toBe("refuse");
    expect(moved.findings[0]?.message).toContain("changes across the last 2000 ms");
    const still = await read(artifact(watched(false)));
    expect(still.verdict).toBe("pass");
    expect(still.note).toContain("painted, still");
  });
  it("is not evaluated without the report, and never a pass", async () => {
    const missing = await read({});
    expect(missing.verdict).toBe("not-evaluated");
    expect(missing.reason).toContain("render-report");
    const garbage = await read(artifact('{"version":2}'));
    expect(garbage.verdict).toBe("not-evaluated");
  });
});
