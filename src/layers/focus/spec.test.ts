import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FOCUS_DIFF_MIN } from "./judge.ts";
const KIT = resolve(import.meta.dirname, "../../..");
const webTops = (): string => readFileSync(resolve(KIT, "WEB_TOPS.md"), "utf8");
const driver = (): string => readFileSync(resolve(KIT, "src/layers/render/drive.mjs"), "utf8");
/** Section 7's keyboard-walk paragraph, which is where a project reads what the walk does. */
function walkParagraph(): string {
  const at = webTops().indexOf("**The keyboard walk.**");
  if (at === -1) throw new Error("section 7 has no keyboard-walk paragraph");
  const text = webTops();
  const end = text.indexOf("\n**", at + 1);
  return text.slice(at, end === -1 ? undefined : end).replace(/\s+/gu, " ");
}
/** The number the driver caps its walk at, read from the source the driver runs. */
function tabCap(): number {
  const found = /const FOCUS_MAX_TABS = (\d+);/u.exec(driver());
  if (found?.[1] === undefined) throw new Error("the driver has no FOCUS_MAX_TABS");
  return Number(found[1]);
}
describe("M5 G3: section 7 states the keyboard walk the code keeps", () => {
  it("names the walk, the cell it runs on, the Tab cap and the pixel measurement", () => {
    const paragraph = walkParagraph();
    expect(paragraph).toContain("presses Tab through the tab order");
    expect(paragraph).toContain("no reduce, no theme");
    expect(paragraph).toContain(`${String(tabCap())} Tabs`);
    expect(paragraph).toContain("screenshots the region");
    expect(paragraph).toContain("pixelmatch");
  });
  it("states the same 8 px threshold the judge holds, not a number of its own", () => {
    expect(walkParagraph()).toContain(`Under ${String(FOCUS_DIFF_MIN)} px`);
  });
  it("says frames are not walked, and a cell that meets one is not-evaluated, naming it", () => {
    const paragraph = walkParagraph();
    expect(paragraph).toContain("does not enter frames");
    expect(paragraph).toContain("`not-evaluated`");
    expect(paragraph).toContain("focus entered iframe#f; content inside frames is not walked");
    // The tags the doc names are the tags the walk refuses to enter.
    const driverSource = driver();
    for (const tag of ["IFRAME", "FRAME", "OBJECT", "EMBED"]) {
      expect(driverSource).toContain(`"${tag}"`);
    }
  });
  it("says a trap or a walk that reaches nothing is not-evaluated, and the caret is not an indicator", () => {
    const paragraph = walkParagraph();
    expect(paragraph).toContain("traps on one element");
    expect(paragraph).toContain("`not-evaluated`");
    expect(paragraph).toContain("caret is painted clear");
    expect(paragraph).toContain("explanation only");
  });
});
