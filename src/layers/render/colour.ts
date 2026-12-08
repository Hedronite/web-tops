/** The colour decisions the driver makes in Node: parsing, compositing and the tokens a trace carries. */
export interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly alpha?: number;
}
/** The culori surface these functions use. */
export interface Culori {
  readonly parse: (text: string) => (Rgb & { readonly a?: number }) | undefined;
  readonly converter: (mode: string) => (parsed: Rgb & { readonly a?: number }) => Rgb;
}
/** A colour in sRGB channels, with alpha. */
export interface Colour {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}
/** One measured pair, as the page read it. */
export interface Pair {
  readonly selector: string;
  readonly kind: string;
  readonly large: boolean;
  readonly foreground: string;
  readonly background: readonly string[];
  readonly traceKey?: string;
}
/** What the trace found for one pair. */
export interface Trace {
  readonly token?: string;
  readonly backgroundToken?: string;
}
export type Traces = Readonly<Record<string, Trace>>;
const WHITE = "rgb(255, 255, 255)";
/** The colours a token trace maps: kind and selector to the token each pair kind was painted with. */
export const traceKeyOf = (kind: string, selector: string): string => `${kind}\u001e${selector}`;
/** A colour as culori reads it, in sRGB with its alpha, or undefined. */
export const parsedColour = (culori: Culori, text: string): Colour | undefined => {
  const parsed = culori.parse(text);
  if (parsed === undefined) return undefined;
  const rgb = culori.converter("rgb")(parsed);
  return { r: rgb.r, g: rgb.g, b: rgb.b, a: rgb.alpha ?? 1 };
};
/** One colour over another, source-over, in sRGB channels. */
export const overColour = (above: Colour, below: Colour): Colour => ({
  r: above.r * above.a + below.r * (1 - above.a),
  g: above.g * above.a + below.g * (1 - above.a),
  b: above.b * above.a + below.b * (1 - above.a),
  a: above.a + below.a * (1 - above.a),
});
/** A colour as the CSS the report carries. */
export const cssColour = (colour: Colour): string => {
  const channel = (value: number): number => Math.round(Math.min(1, Math.max(0, value)) * 255);
  return `rgb(${String(channel(colour.r))}, ${String(channel(colour.g))}, ${String(channel(colour.b))})`;
};
/** The parsed layers of a stack that paint anything at all. */
export const paintedLayers = (culori: Culori, stack: readonly string[]): readonly Colour[] =>
  stack
    .map((one) => parsedColour(culori, one))
    .filter((one): one is Colour => one !== undefined && one.a > 0);
/**
 * The stack composited bottom-up: layers below the first opaque one are irrelevant, and every layer above it lands
 * over what is under it, which is what a translucent card over a page background paints.
 */
export const blendStack = (painted: readonly Colour[]): Colour => {
  const bottom = { r: 1, g: 1, b: 1, a: 1 };
  return [...painted].reverse().reduce((under, layer) => overColour(layer, under), bottom);
};
/**
 * The painted background behind a pair: the stack the page read, composited from the bottom up with source-over,
 * stopping at the first opaque layer. A single layer is kept verbatim.
 */
export const backgroundOf = (culori: Culori, stack: readonly string[]): { colour: string } => {
  const painted = paintedLayers(culori, stack);
  if (painted.length === 0) return { colour: WHITE };
  if (stack.length === 1) return { colour: stack[0] ?? WHITE };
  return { colour: cssColour(blendStack(painted)) };
};
/** A pair with its composited background, and the token each side was painted with when the trace ran. */
export const tokenPart = (trace: Trace): { token?: string } =>
  trace.token === undefined ? {} : { token: trace.token };
/** The background token, when the trace found one: it already names the nearest painted layer. */
export const backgroundTokenPart = (trace: Trace): { backgroundToken?: string } =>
  trace.backgroundToken === undefined ? {} : { backgroundToken: trace.backgroundToken };
export const pairWithBackground = (
  culori: Culori,
  pair: Pair,
  traces: Traces,
): Omit<Pair, "background"> & { background: string; token?: string; backgroundToken?: string } => {
  const back = backgroundOf(culori, pair.background);
  const lookup = pair.traceKey ?? pair.selector;
  const traceKey = traceKeyOf(pair.kind, lookup);
  const trace = (Object.hasOwn(traces, traceKey) ? Reflect.get(traces, traceKey) : undefined) ?? {};
  const tokens = { ...tokenPart(trace), ...backgroundTokenPart(trace) };
  return {
    selector: pair.selector,
    kind: pair.kind,
    large: pair.large,
    foreground: pair.foreground,
    background: back.colour,
    ...tokens,
  };
};
/** The tokens a request asks the trace to paint, or none, which runs the render mode. */
export const tokensOf = (request: { readonly tokens?: readonly string[] }): readonly string[] =>
  request.tokens ?? [];

/** The sentinel colour the trace paints a token with: a value no page paints by accident (W-42). */
export const sentinelFor = (index: number): string =>
  `rgb(${String(13 + index)}, ${String(7 + index * 3)}, ${String(211 - index)})`;
