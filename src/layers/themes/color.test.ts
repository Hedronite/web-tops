import { describe, expect, it } from "vitest";
import type { WebTopsConfig } from "../../config/types.ts";
import { contrast, over, p3ToRgba, parseColor } from "./color.ts";
import { contractOf, contractProblems, modeOf } from "./contract.ts";

/** A channel as 8-bit sRGB, the way a reference colour is written. */
const byte = (channel: number): number => Math.round(channel * 255);

/** A colour, or a failure that names the text that did not parse. */
function colour(text: string): NonNullable<ReturnType<typeof parseColor>> {
  const parsed = parseColor(text);
  if (parsed === undefined) throw new Error(`${text} must parse`);
  return parsed;
}

/** The 8-bit channels of a colour written in any accepted form. */
const bytes = (text: string): readonly number[] => {
  const parsed = colour(text);
  return [byte(parsed.r), byte(parsed.g), byte(parsed.b)];
};

/** A config whose themes layer is the one this file is about. */
const withThemes = (
  themes: NonNullable<NonNullable<WebTopsConfig["layers"]>["themes"]>,
): WebTopsConfig => ({
  protocol: "web-tops/0.3.0",
  version: "0.3.0",
  package: "probe",
  class: "web-app",
  enforce: "hard",
  baseline: "origin/main",
  report: { path: "report.json" },
  layers: { themes },
});
const tokens: WebTopsConfig = withThemes({
  switch: { mechanism: "attribute", name: "data-theme" },
  schemes: ["light", "dark"],
  tokens: ["--ink", "--paper"],
});
const noTokens: WebTopsConfig = withThemes({
  switch: { mechanism: "class", name: "dark" },
  schemes: ["light", "dark"],
});
const bare: WebTopsConfig = withThemes({ schemes: [] });

/** The trace a config's contract asks for, or a failure when it has no contract. */
function traceOf(config: WebTopsConfig): string {
  const contract = contractOf(config);
  if (contract === undefined) throw new Error("the config declares no contract");
  return modeOf(contract);
}

describe("G5: a theme colour parses the way the browser computes it", () => {
  it("parses the three primary colours in oklch() to their sRGB bytes", () => {
    expect(bytes("oklch(0.62796 0.25768 29.234)")).toEqual([255, 0, 0]);
    expect(bytes("oklch(0.86644 0.29483 142.5)")).toEqual([0, 255, 0]);
    expect(bytes("oklch(0.45201 0.31321 264.05)")).toEqual([0, 0, 255]);
  });
  it("parses display-p3 through its own primaries: white and black are exact, saturated red leaves the gamut", () => {
    const white = colour("color(display-p3 1 1 1)");
    const black = colour("color(display-p3 0 0 0)");
    const red = p3ToRgba(1, 0, 0, 1);
    expect([white.r, white.g, white.b].map((one) => Math.round(one * 1e9) / 1e9)).toEqual([
      1, 1, 1,
    ]);
    expect([black.r, black.g, black.b]).toEqual([0, 0, 0]);
    // p3 red is outside sRGB, so the channels clamp: red stays 1 and the others clamp to 0.
    expect([byte(red.r), byte(red.g), byte(red.b)]).toEqual([255, 0, 0]);
  });
  it("reads alpha from a slash, from rgba(), and from an eight-digit hex", () => {
    expect(colour("oklch(0.5 0 0 / 0.5)").a).toBe(0.5);
    expect(colour("rgba(0, 0, 0, 0.25)").a).toBe(0.25);
    expect(colour("#00000080").a).toBeCloseTo(128 / 255, 6);
    expect(colour("#0008").a).toBeCloseTo(136 / 255, 6);
  });
  it("gives the same ratio for the same colour however it is written", () => {
    const white = colour("#ffffff");
    const hex = colour("#ff0000");
    expect(contrast(colour("oklch(0.62796 0.25768 29.234)"), white)).toBeCloseTo(
      contrast(hex, white),
      2,
    );
    expect(contrast(colour("rgb(255, 0, 0)"), white)).toBeCloseTo(contrast(hex, white), 2);
    expect(contrast(hex, white)).toBeCloseTo(3.998, 3);
  });
  it("gives the WCAG ratios the standard names: black on white is 21, and #777777 on white is about 4.48", () => {
    expect(contrast(colour("#000"), colour("#fff"))).toBeCloseTo(21, 6);
    expect(contrast(colour("#777"), colour("#fff"))).toBeCloseTo(4.478, 3);
    expect(contrast(colour("#fff"), colour("#fff"))).toBe(1);
  });
  it("composites a translucent colour over its background before the ratio is taken", () => {
    const landed = over(colour("rgba(0, 0, 0, 0.5)"), colour("#fff"));
    expect(landed.a).toBe(1);
    expect(byte(landed.r)).toBe(128);
    // Half black over white is sRGB 0.5, whose relative luminance is about 0.214, so the ratio is 5.28.
    expect(contrast(landed, colour("#000"))).toBeCloseTo(5.28, 2);
  });
  it("refuses what is not a colour rather than guessing one", () => {
    expect(parseColor("var(--ink)")).toBeUndefined();
    expect(parseColor("#12345")).toBeUndefined();
    expect(parseColor("oklch(0.5 0.1)")).toBeUndefined();
    expect(parseColor("rgb(1 2)")).toBeUndefined();
    expect(parseColor("color(rec2020 1 0 0)")).toBeUndefined();
    expect(parseColor("rebeccapurple")).toBeUndefined();
    expect(parseColor("oklch(0.5 0.1 20 / nope)")).toBeUndefined();
    expect(parseColor("rgb(1 2 3 4 5)")).toBeUndefined();
    expect(parseColor("rgb(1 2 3 / nope)")).toBeUndefined();
    expect(parseColor("oklch(a b c)")).toBeUndefined();
    expect(parseColor("rgb(infinity 0 0)")).toBeUndefined();
  });
  it("reads percentages, the srgb space, and the comma form the theme files use", () => {
    expect(bytes("rgb(100% 0% 0%)")).toEqual([255, 0, 0]);
    expect(bytes("color(srgb 1 0 0)")).toEqual([255, 0, 0]);
    expect(bytes("rgba(255, 0, 0, 0.5)")).toEqual([255, 0, 0]);
    expect(colour("rgb(255 0 0 / 50%)").a).toBe(0.5);
  });
});

describe("G5: the themes contract", () => {
  it("names the trace the declared tokens choose, and the per-theme render when none are declared", () => {
    expect(traceOf(tokens)).toBe("tokens");
    expect(traceOf(noTokens)).toBe("per-theme");
  });
  it("fails a contract that is on without a switch or schemes, and never asks for tokens", () => {
    expect(contractProblems(bare).map((one) => one.pointer)).toEqual([
      "/layers/themes/switch",
      "/layers/themes/schemes",
    ]);
    expect(contractProblems(tokens)).toEqual([]);
    expect(contractProblems(noTokens)).toEqual([]);
  });
  it("reads no contract at all from a layer that is on but still missing its parts", () => {
    expect(contractOf(bare)).toBeUndefined();
    expect(
      contractOf({ ...bare, layers: { themes: { switch: { mechanism: "class", name: "dark" } } } }),
    ).toBeUndefined();
  });
  it("reads no contract at all when the layer is switched off", () => {
    const off: WebTopsConfig = withThemes({
      enabled: false,
      switch: { mechanism: "media", name: "x" },
      schemes: ["light"],
    });
    expect(contractOf(off)).toBeUndefined();
    expect(contractProblems(off)).toEqual([]);
  });
});
