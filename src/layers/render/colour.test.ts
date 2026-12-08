import { describe, expect, it } from "vitest";
import {
  backgroundOf,
  backgroundTokenPart,
  blendStack,
  cssColour,
  overColour,
  paintedLayers,
  pairWithBackground,
  parsedColour,
  sentinelFor,
  tokenPart,
  tokensOf,
  traceKeyOf,
  type Colour,
  type Culori,
  type Pair,
  type Rgb,
} from "./colour.ts";

const RED: Colour = { r: 1, g: 0, b: 0, a: 1 };
const BLUE_HALF: Colour = { r: 0, g: 0, b: 1, a: 0.5 };
const WHITE: Colour = { r: 1, g: 1, b: 1, a: 1 };
const table: Readonly<Record<string, Colour>> = {
  "#f00": RED,
  "rgba(0, 0, 255, 0.5)": BLUE_HALF,
  transparent: { r: 0, g: 0, b: 0, a: 0 },
  "#0f0": { r: 0, g: 1, b: 0, a: 1 },
};
const culori = {
  parse: (text: string): (Rgb & { readonly a?: number }) | undefined => table[text],
  converter:
    (mode: string) =>
    (parsed: Rgb & { readonly a?: number }): Rgb => {
      expect(mode).toBe("rgb");
      return {
        r: parsed.r,
        g: parsed.g,
        b: parsed.b,
        ...(parsed.a === undefined ? {} : { alpha: parsed.a }),
      };
    },
} satisfies Culori;

describe("the colour decisions", () => {
  it("keys a trace by its kind and selector", () => {
    expect(traceKeyOf("text", "p")).toBe("text\u001ep");
    expect(traceKeyOf("border", "div")).toBe("border\u001ediv");
  });
  it("reads a colour, defaults its alpha to one, and gives undefined for text culori cannot parse", () => {
    expect(parsedColour(culori, "#f00")).toEqual(RED);
    expect(parsedColour(culori, "rgba(0, 0, 255, 0.5)")).toEqual(BLUE_HALF);
    expect(parsedColour(culori, "not-a-colour")).toBeUndefined();
  });
  it("composites one colour over another in source-over, channel by channel", () => {
    expect(overColour(BLUE_HALF, RED)).toEqual({ r: 0.5, g: 0, b: 0.5, a: 1 });
    expect(
      overColour({ r: 0.25, g: 0.5, b: 0.75, a: 0.5 }, { r: 0.5, g: 0.25, b: 0.75, a: 1 }),
    ).toEqual({ r: 0.375, g: 0.375, b: 0.75, a: 1 });
    expect(overColour({ r: 0.2, g: 0.4, b: 0.6, a: 0.5 }, { r: 0, g: 0, b: 0, a: 0.5 })).toEqual({
      r: 0.1,
      g: 0.2,
      b: 0.3,
      a: 0.75,
    });
  });
  it("writes a colour as clamped, rounded CSS channels", () => {
    expect(cssColour({ r: 0.5, g: 1, b: 0, a: 1 })).toBe("rgb(128, 255, 0)");
    expect(cssColour({ r: 1.2, g: -0.2, b: 0.25, a: 1 })).toBe("rgb(255, 0, 64)");
  });
  it("keeps only the layers that paint anything", () => {
    expect(paintedLayers(culori, ["#f00", "transparent", "nope", "rgba(0, 0, 255, 0.5)"])).toEqual([
      RED,
      BLUE_HALF,
    ]);
    expect(paintedLayers(culori, ["transparent"])).toEqual([]);
  });
  it("composites a stack bottom-up, stopping at the first opaque layer, with white below an unpainted stack", () => {
    expect(blendStack([BLUE_HALF])).toEqual({ r: 0.5, g: 0.5, b: 1, a: 1 });
    expect(blendStack([BLUE_HALF, RED, { r: 0, g: 1, b: 0, a: 1 }])).toEqual({
      r: 0.5,
      g: 0,
      b: 0.5,
      a: 1,
    });
    expect(blendStack([])).toEqual(WHITE);
    expect(blendStack([BLUE_HALF, { r: 0, g: 1, b: 0, a: 0.5 }])).toEqual({
      r: 0.25,
      g: 0.5,
      b: 0.75,
      a: 1,
    });
    expect(blendStack([{ r: 0, g: 1, b: 0, a: 1 }, BLUE_HALF])).toEqual({
      r: 0,
      g: 1,
      b: 0,
      a: 1,
    });
  });
  it("keeps a lone layer verbatim and composites more than one", () => {
    expect(backgroundOf(culori, ["rgba(0, 0, 255, 0.5)"])).toEqual({
      colour: "rgba(0, 0, 255, 0.5)",
    });
    expect(backgroundOf(culori, [])).toEqual({ colour: "rgb(255, 255, 255)" });
    expect(backgroundOf(culori, ["transparent"])).toEqual({ colour: "rgb(255, 255, 255)" });
    expect(backgroundOf(culori, ["rgba(0, 0, 255, 0.5)", "#f00"])).toEqual({
      colour: "rgb(128, 0, 128)",
    });
  });
  it("carries a token only when the trace names one", () => {
    expect(tokenPart({ token: "fg" })).toEqual({ token: "fg" });
    expect(tokenPart({})).toEqual({});
    expect(backgroundTokenPart({ backgroundToken: "bg" })).toEqual({ backgroundToken: "bg" });
    expect(backgroundTokenPart({})).toEqual({});
  });
  it("joins a pair to its composited background and the tokens its trace found", () => {
    const pair: Pair = {
      selector: "p",
      kind: "text",
      large: false,
      foreground: "#f00",
      background: ["rgba(0, 0, 255, 0.5)", "#f00"],
    };
    const traces = { "text\u001ep": { token: "fg", backgroundToken: "bg" } };
    expect(pairWithBackground(culori, pair, traces)).toEqual({
      selector: "p",
      kind: "text",
      large: false,
      foreground: "#f00",
      background: "rgb(128, 0, 128)",
      token: "fg",
      backgroundToken: "bg",
    });
  });
  it("uses a trace key when the pair has one, and ignores an inherited entry", () => {
    const pair: Pair = {
      selector: "p",
      kind: "text",
      large: false,
      foreground: "#f00",
      background: ["#f00"],
      traceKey: "key",
    };
    expect(pairWithBackground(culori, pair, { "text\u001ekey": { token: "fg" } })).toMatchObject({
      token: "fg",
    });
    const inherited: Record<string, { token?: string }> = {};
    Reflect.setPrototypeOf(inherited, { "text\u001ep": { token: "fg" } });
    expect(pairWithBackground(culori, pair, inherited)).not.toHaveProperty("token");
  });
  it("reads the requested tokens, or none", () => {
    expect(tokensOf({ tokens: ["fg"] })).toEqual(["fg"]);
    expect(tokensOf({})).toEqual([]);
  });
});

describe("the token sentinel", () => {
  it("paints a value no page paints by accident", () => {
    expect(sentinelFor(0)).toBe("rgb(13, 7, 211)");
    expect(sentinelFor(2)).toBe("rgb(15, 13, 209)");
  });
});
