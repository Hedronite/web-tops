import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { LARGE_MIN, TEXT_MIN } from "./judge.ts";
const KIT = resolve(import.meta.dirname, "../../..");
/** Section 7 alone, so a change outside it cannot satisfy or break what this file pins. */
const section7 = (): string => {
  const text = readFileSync(resolve(KIT, "WEB_TOPS.md"), "utf8");
  const start = text.indexOf("## 7. Build-output and class layers");
  const end = text.indexOf("## 8. ");
  if (start === -1 || end === -1) throw new Error("WEB_TOPS.md has no section 7 or 8");
  return text.slice(start, end);
};
const paragraph = (): string => {
  const section = section7();
  const at = section.indexOf("**The contrast trace.**");
  if (at === -1) throw new Error("section 7 has no contrast-trace paragraph");
  const end = section.indexOf("\n**", at + 1);
  return section.slice(at, end === -1 ? undefined : end).replace(/\s+/gu, " ");
};
describe("M5 G6: section 7 states the contrast trace the judge keeps", () => {
  it("names both modes, the token sentinel, and the nearest painted background", () => {
    const text = paragraph();
    expect(text).toContain("With tokens");
    expect(text).toContain("sentinel");
    expect(text).toContain("without tokens it renders each theme and scheme");
    expect(text).toContain("nearest painted background");
    expect(text).toContain("the report says which mode ran");
  });
  it("states the two thresholds the judge holds, not numbers of its own", () => {
    const text = paragraph();
    expect(text).toContain(`${String(TEXT_MIN)}:1 for text`);
    expect(text).toContain(`${String(LARGE_MIN)}:1 for large text and UI parts`);
  });
  it("says a pair failing in one of N schemes fails, naming the pair, the theme and the place", () => {
    const text = paragraph();
    expect(text).toContain("fails in one of N schemes fails");
    expect(text).toContain("naming the pair, the theme and the place");
  });
  it("says an unattributable colour is not-evaluated with its location, never a silent pass", () => {
    const text = paragraph();
    expect(text).toContain("gradient");
    expect(text).toContain("`not-evaluated`");
    expect(text).toContain("never passes silently");
  });
});
