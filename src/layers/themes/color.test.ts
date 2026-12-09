import { PROTOCOL } from "../../config/protocol.ts";
import { describe, expect, it } from "vitest";
import type { WebTopsConfig } from "../../config/types.ts";
import { contrast, luminance, over, parseColor } from "./color.ts";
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
  protocol: `web-tops/${PROTOCOL}`,
  version: PROTOCOL,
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
    expect([white.r, white.g, white.b].map((one) => Math.round(one * 1e9) / 1e9)).toEqual([
      1, 1, 1,
    ]);
    expect([black.r, black.g, black.b]).toEqual([0, 0, 0]);
    // p3 red is outside sRGB, so the channels clamp: red stays 1 and the others clamp to 0.
    expect(bytes("color(display-p3 1 0 0)")).toEqual([255, 0, 0]);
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
  it("composites a channel that carries the ink, not only a channel that is zero", () => {
    const red = over(colour("rgba(255, 0, 0, 0.5)"), colour("#000"));
    expect([byte(red.r), byte(red.g), byte(red.b)]).toEqual([128, 0, 0]);
    const green = over(colour("rgba(0, 255, 0, 0.5)"), colour("#000"));
    expect([byte(green.r), byte(green.g), byte(green.b)]).toEqual([0, 128, 0]);
    const blue = over(colour("rgba(0, 0, 255, 0.5)"), colour("#000"));
    expect([byte(blue.r), byte(blue.g), byte(blue.b)]).toEqual([0, 0, 128]);
  });
  it("takes the linear leg at exactly the transfer threshold, in IEEE-754", () => {
    // The two legs differ by about 2.3e-9 at 0.04045; an exact double pins the linear one.
    expect(luminance({ r: 0.04045, g: 0, b: 0, a: 1 })).toBe(0.2126 * (0.04045 / 12.92));
  });
  it("composites each channel by its own weight, not by one channel's", () => {
    const landed = over(colour("rgba(0, 0, 255, 0.5)"), colour("#fff"));
    expect([byte(landed.r), byte(landed.g), byte(landed.b)]).toEqual([128, 128, 255]);
  });
  it("composites a translucent colour over its background before the ratio is taken", () => {
    const landed = over(colour("rgba(0, 0, 0, 0.5)"), colour("#fff"));
    expect(landed.a).toBe(1);
    expect(byte(landed.r)).toBe(128);
    // Half black over white is sRGB 0.5, whose relative luminance is about 0.214, so the ratio is 5.28.
    expect(contrast(landed, colour("#000"))).toBeCloseTo(5.28, 2);
  });
  it("moves the dark half of the transfer through its linear leg, so a near-black p3 colour stays where it is", () => {
    // p3 0.03 decodes below 0.0031308, so encode takes the linear leg: 0.03 in, 0.03 out.
    expect(bytes("color(display-p3 0.03 0.03 0.03)")).toEqual([8, 8, 8]);
  });
  it("reads an uppercase hex, a unit after a space, and a body with more spaces than it needs", () => {
    expect(bytes("#FFFFFF")).toEqual([255, 255, 255]);
    expect(colour("rgb(1 2 3 / 50% )").a).toBe(0.5);
    expect(bytes("oklch(0.5  0  0)")).toEqual([99, 99, 99]);
  });
  it("refuses a colour the parser throws on, rather than letting the throw escape", () => {
    expect(parseColor("oklch(0.5 0.1 20degdeg)")).toBeUndefined();
  });
  it("reads a named colour and a wider colour space the library knows, clamped to what sRGB shows", () => {
    expect(bytes("rebeccapurple")).toEqual([102, 51, 153]);
    expect(bytes("color(rec2020 1 0 0)")).toEqual([255, 0, 0]);
  });
  it("reads a CSS Color 4 none channel as zero, so no ratio is ever NaN", () => {
    for (const text of [
      "rgb(none 0 0)",
      "rgb(0 none 0)",
      "rgb(0 0 none)",
      "color(srgb none 0 0)",
    ]) {
      const parsed = colour(text);
      expect([parsed.r, parsed.g, parsed.b].every((channel) => Number.isFinite(channel))).toBe(
        true,
      );
      expect(Number.isFinite(contrast(parsed, colour("#fff")))).toBe(true);
    }
  });
  it("reads a none alpha as transparent, not as opaque", () => {
    expect(colour("rgb(255 0 0 / none)").a).toBe(0);
    expect(colour("oklch(0.5 0.1 250 / none)").a).toBe(0);
    expect(colour("color(display-p3 0.5 0.5 0.5 / none)").a).toBe(0);
    expect(colour("  rgb(255 0 0 /  none )  ").a).toBe(0);
    expect(colour("rgb(255 0 0)").a).toBe(1);
  });
  it("refuses what is not a colour rather than guessing one", () => {
    expect(parseColor("var(--ink)")).toBeUndefined();
    expect(parseColor("#12345")).toBeUndefined();
    expect(parseColor("oklch(0.5 0.1)")).toBeUndefined();
    expect(parseColor("rgb(1 2)")).toBeUndefined();
    expect(parseColor("oklch(0.5 0.1 20 / nope)")).toBeUndefined();
  });
  it("splits the sRGB transfer at its own thresholds, so a dark channel is linear and a bright one is a power", () => {
    // 10/255 is below 0.04045 and reads through the linear leg; 255 is above it and reads through the power leg.
    expect(bytes("#0a0a0a")).toEqual([10, 10, 10]);
    expect(bytes("#ffffff")).toEqual([255, 255, 255]);
    expect(contrast(colour("#0a0a0a"), colour("#fff"))).toBeCloseTo(19.8, 2);
    // A p3 colour with three different channels reads through each matrix term.
    expect(bytes("color(display-p3 0.3 0.5 0.4)")).toEqual([57, 129, 100]);
  });
  it("trims the text it is given and insists the whole text is the colour", () => {
    expect(bytes("  #ffffff  ")).toEqual([255, 255, 255]);
    expect(bytes("rgb( 255  0   0 )")).toEqual([255, 0, 0]);
    expect(parseColor("#12345")).toBeUndefined();
  });
  it("reads the alpha of a four-digit hex as its fourth digit, and of a three-digit one as 1", () => {
    expect(colour("#fff0").a).toBe(0);
    expect(colour("#fff").a).toBe(1);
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
  it("treats an empty token list as no tokens: the per-theme render runs", () => {
    expect(
      traceOf(
        withThemes({
          switch: { mechanism: "class", name: "dark" },
          schemes: ["light"],
          tokens: [],
        }),
      ),
    ).toBe("per-theme");
  });
  it("reads no contract from a scheme list with no switch beside it", () => {
    expect(contractOf(withThemes({ schemes: ["light"] }))).toBeUndefined();
  });
  it("reads no contract from an empty scheme list, though the key is there", () => {
    expect(
      contractOf(withThemes({ switch: { mechanism: "class", name: "dark" }, schemes: [] })),
    ).toBeUndefined();
  });
  it("asks for schemes when the key is absent, not only when it is empty", () => {
    const noSchemes: WebTopsConfig = withThemes({ switch: { mechanism: "class", name: "dark" } });
    expect(contractProblems(noSchemes)).toEqual([
      {
        pointer: "/layers/themes/schemes",
        message:
          "layers.themes.schemes is required when the layer is on: name at least one scheme (section 7)",
      },
    ]);
  });
  it("fails a contract that is on without a switch or schemes, and never asks for tokens", () => {
    expect(contractProblems(bare)).toEqual([
      {
        pointer: "/layers/themes/switch",
        message:
          "layers.themes.switch is required when the layer is on: name the mechanism and the name it switches (section 7)",
      },
      {
        pointer: "/layers/themes/schemes",
        message:
          "layers.themes.schemes is required when the layer is on: name at least one scheme (section 7)",
      },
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
