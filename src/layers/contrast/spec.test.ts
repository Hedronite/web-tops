import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { LARGE_MIN, TEXT_MIN } from "./judge.ts";
const KIT = resolve(import.meta.dirname, "../../..");
const paragraph = (): string => {
  const text = readFileSync(resolve(KIT, "WEB_TOPS.md"), "utf8");
  const at = text.indexOf("**The contrast trace.**");
  if (at === -1) throw new Error("section 7 has no contrast-trace paragraph");
  const end = text.indexOf("\n**", at + 1);
  return text.slice(at, end === -1 ? undefined : end).replace(/\s+/gu, " ");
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
