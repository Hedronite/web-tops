import { describe, expect, it } from "vitest";
import { belowThreshold, displayed, judgeContrast, ratioOf, LARGE_MIN, TEXT_MIN } from "./judge.ts";
import type { ContrastCell, ContrastFacts, ContrastPair } from "./types.ts";
const pair = (over: Partial<ContrastPair> = {}): ContrastPair => ({
  theme: "dark",
  route: "/",
  selector: "p.note",
  kind: "text",
  foreground: "#000",
  background: "#fff",
  large: false,
  ...over,
});
const facts = (over: Partial<ContrastFacts> = {}): ContrastFacts => ({
  mode: "render",
  pairs: [pair()],
  unattributed: [],
  ...over,
});
const cell = (contrast: ContrastFacts | undefined): ContrastCell => ({
  route: "/",
  width: 1280,
  status: 200,
  agreed: true,
  ...(contrast === undefined ? {} : { contrast }),
});
const report = (cells: readonly ContrastCell[]) => ({ version: 1 as const, cells });
/** A pair that fails its threshold, with the tokens the trace gave it when there are any. */
const faint = (token?: string, backgroundToken?: string): ContrastPair =>
  pair({
    foreground: "rgb(232, 232, 232)",
    background: "rgb(255, 255, 255)",
    ...(token === undefined ? {} : { token }),
    ...(backgroundToken === undefined ? {} : { backgroundToken }),
  });
/** The first refusal message a pair is judged with. */
function failingMessage(one: ContrastPair): string {
  const judged = judgeContrast(report([cell(facts({ pairs: [one] }))]));
  return judged.verdict === "refuse" ? (judged.findings[0]?.message ?? "") : "";
}
/** The note a pass over one cell of these pairs carries. */
const notes = (pairs: readonly ContrastPair[]): string => {
  const judged = judgeContrast(report([cell(facts({ pairs }))]));
  return judged.verdict === "pass" ? judged.note : "";
};
describe("G6 the contrast judge: thresholds, modes, and what decides nothing", () => {
  it("passes a pair above its threshold, naming the mode and the least ratio", () => {
    const judged = judgeContrast(report([cell(facts())]));
    expect(judged.verdict).toBe("pass");
    expect(judged.verdict === "pass" ? judged.note : "").toContain("render trace");
    expect(judged.verdict === "pass" ? judged.note : "").toContain("21.00:1");
  });
  it("holds text to 4.5:1 and large text, a ring and a UI boundary to 3:1", () => {
    const between = pair({ foreground: "#7a7a7a", background: "#fff" });
    const measured = ratioOf(between) ?? 0;
    expect(measured).toBeLessThan(TEXT_MIN);
    expect(measured).toBeGreaterThan(LARGE_MIN);
    // The same pair passes as large text, a ring and a UI boundary, and fails as body text.
    const passes = judgeContrast(
      report([
        cell(
          facts({
            pairs: [
              { ...between, large: true },
              { ...between, kind: "ring" },
              { ...between, kind: "ui" },
            ],
          }),
        ),
      ]),
    );
    expect(passes.verdict).toBe("pass");
    expect(judgeContrast(report([cell(facts({ pairs: [between] }))])).verdict).toBe("refuse");
  });
  it("refuses a pair that fails in one theme and names the pair, the theme and the place", () => {
    const failsInLight = pair({
      theme: "light",
      selector: "a.link",
      foreground: "#d0d0d0",
      background: "#fff",
    });
    const judged = judgeContrast(
      report([cell(facts({ pairs: [pair({ theme: "dark" }), failsInLight] }))]),
    );
    expect(judged.verdict).toBe("refuse");
    expect(judged.findings[0]?.message).toContain("light at /");
    expect(judged.findings[0]?.message).toContain("a.link");
    expect(judged.findings[0]?.message).toContain("under 4.5:1");
  });
  it("never passes a colour it cannot attribute: a gradient or an image is not-evaluated with its place", () => {
    const judged = judgeContrast(
      report([
        cell(
          facts({
            unattributed: [
              {
                theme: "dark",
                route: "/hero",
                selector: "h1.hero",
                reason: "background is a gradient",
              },
            ],
          }),
        ),
      ]),
    );
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain("h1.hero");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain("gradient");
  });
  it("refuses real failures even beside an unattributed colour, and says which mode ran", () => {
    const judged = judgeContrast(
      report([
        cell(
          facts({
            mode: "sentinel",
            pairs: [pair({ foreground: "#eee", background: "#fff" })],
            unattributed: [{ theme: "dark", route: "/", selector: ".x", reason: "color-mix()" }],
          }),
        ),
      ]),
    );
    expect(judged.verdict).toBe("refuse");
    expect(judged.verdict === "refuse" ? judged.mode : "").toBe("sentinel");
  });
  it("names the token beside each colour the trace attributed, and the plain colour when it did not", () => {
    expect(failingMessage(faint("--ink", "--paper"))).toContain(
      "--ink (rgb(232, 232, 232)) on --paper (rgb(255, 255, 255))",
    );
    expect(failingMessage(faint())).toContain("p.note: rgb(232, 232, 232) on rgb(255, 255, 255)");
  });
  it("compares the exact ratio: 4.4999 fails 4.5, 4.5 passes, 2.9999 fails 3, 3.0 passes", () => {
    expect(belowThreshold(4.4999, 4.5)).toBe(true);
    expect(belowThreshold(4.5, 4.5)).toBe(false);
    expect(belowThreshold(2.9999, 3)).toBe(true);
    expect(belowThreshold(3, 3)).toBe(false);
  });
  it("displays a ratio truncated, never rounded up", () => {
    expect(displayed(4.4999)).toBe("4.49");
    expect(displayed(4.5)).toBe("4.50");
    expect(displayed(2.9999)).toBe("2.99");
  });
  it("joins two unreadable places with a semicolon", () => {
    const two = judgeContrast(
      report([
        cell(
          facts({
            pairs: [
              pair({ foreground: "not a colour" }),
              pair({ background: "also not a colour" }),
            ],
          }),
        ),
      ]),
    );
    expect(two.verdict === "not-evaluated" ? two.reason : "").toContain("; ");
  });
  it("names the rule, the place and the ratio of the pair it refuses", () => {
    const judged = judgeContrast(
      report([
        cell(
          facts({
            pairs: [pair({ foreground: "rgb(214, 214, 214)", background: "rgb(255, 255, 255)" })],
          }),
        ),
      ]),
    );
    const finding = judged.findings[0];
    expect(finding?.rule).toBe("contrast");
    expect(finding?.message).toContain("dark at / (1280 CSS px), p.note");
    expect(finding?.message).toContain(
      "rgb(214, 214, 214) on rgb(255, 255, 255) is 1.45:1, under 4.5:1",
    );
  });
  it("says none for the least ratio when no pair carried one, and counts the themes it read", () => {
    const two = notes([pair({ theme: "dark" }), pair({ theme: "light", foreground: "#767676" })]);
    expect(two).toContain("across 2 theme(s)");
    expect(two).toContain("the least 4.54:1");
    const none = notes([]);
    expect(none).toContain("the least none:1");
    expect(none).toContain("across 0 theme(s)");
  });
  it("names a pair it cannot parse, with its place", () => {
    const unreadable = judgeContrast(
      report([cell(facts({ pairs: [pair({ foreground: "not a colour" })] }))]),
    );
    expect(unreadable.verdict === "not-evaluated" ? unreadable.reason : "").toContain(
      "not a pair the reader can parse",
    );
  });
  it("joins two places the trace could not attribute with a semicolon", () => {
    const two = judgeContrast(
      report([
        cell(
          facts({
            unattributed: [
              { theme: "dark", route: "/", selector: "h1", reason: "a gradient" },
              { theme: "light", route: "/", selector: "h2", reason: "an image" },
            ],
          }),
        ),
      ]),
    );
    expect(two.verdict === "not-evaluated" ? two.reason : "").toContain("; ");
  });
  it("names no mode when no cell carried a trace", () => {
    const none = judgeContrast(report([cell(undefined)]));
    expect(none.verdict).toBe("not-evaluated");
    expect(none.verdict === "not-evaluated" ? none.reason : "").toBe(
      "no cell carried a contrast trace",
    );
  });
  it("is not-evaluated when a colour cannot be parsed, and when no cell carried a trace", () => {
    const unreadable = judgeContrast(
      report([cell(facts({ pairs: [pair({ foreground: "not a colour" })] }))]),
    );
    expect(unreadable.verdict).toBe("not-evaluated");
    const empty = judgeContrast(report([cell(undefined)]));
    expect(empty.verdict).toBe("not-evaluated");
    expect(empty.verdict === "not-evaluated" ? empty.reason : "").toBe(
      "no cell carried a contrast trace",
    );
  });
});
