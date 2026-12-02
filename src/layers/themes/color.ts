/** A colour as the browser would compute it: three channels in sRGB, 0 to 1, and an alpha, 0 to 1. */
export interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

/** The sRGB transfer function, decoding a gamma-encoded channel to linear light. */
const decode = (channel: number): number =>
  channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;

/** The sRGB transfer function, encoding linear light for a channel. */
const encode = (channel: number): number =>
  channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055;

const clamp = (value: number): number => Math.min(1, Math.max(0, value));

/** sRGB from linear light, clamped to what sRGB can show. */
const fromLinear = (r: number, g: number, b: number, a: number): Rgba => ({
  r: clamp(encode(r)),
  g: clamp(encode(g)),
  b: clamp(encode(b)),
  a,
});

/** The sRGB channels of an OKLCH colour (CSS Color 4, section 9.3), through linear sRGB. */
export function oklchToRgba(l: number, c: number, h: number, a: number): Rgba {
  const hue = (h * Math.PI) / 180;
  const x = c * Math.cos(hue);
  const y = c * Math.sin(hue);
  const l1 = (l + 0.3963377774 * x + 0.2158037573 * y) ** 3;
  const m1 = (l - 0.1055613458 * x - 0.0638541728 * y) ** 3;
  const s1 = (l - 0.0894841775 * x - 1.291485548 * y) ** 3;
  const r = 4.0767416621 * l1 - 3.3077115913 * m1 + 0.2309699292 * s1;
  const g = -1.2684380046 * l1 + 2.6097574011 * m1 - 0.3413193965 * s1;
  const b = -0.0041960863 * l1 - 0.7034186147 * m1 + 1.707614701 * s1;
  return fromLinear(r, g, b, a);
}

/** The sRGB channels of a display-p3 colour (CSS Color 4, section 10), through linear sRGB. */
export function p3ToRgba(r: number, g: number, b: number, a: number): Rgba {
  const pr = decode(clamp(r));
  const pg = decode(clamp(g));
  const pb = decode(clamp(b));
  const x = 1.224940176 * pr - 0.224940176 * pg;
  const y = -0.042056955 * pr + 1.042056955 * pg;
  const z = -0.019637554 * pr - 0.078636046 * pg + 1.0982736 * pb;
  return fromLinear(x, y, z, a);
}

/** A channel a browser accepts as a number of 255 or as a percentage; both read as 0 to 1. */
const rgbNumber = (text: string): number | undefined => {
  const trimmed = text.trim();
  const percent = trimmed.endsWith("%");
  const value = Number(percent ? trimmed.slice(0, -1) : trimmed);
  if (!Number.isFinite(value)) return undefined;
  return percent ? value / 100 : value / 255;
};

/** A CSS number: unitless, a percentage of one, or an angle in degrees. */
const ANGLE = /deg$/u;
const PERCENT = /%$/u;
function plain(text: string): number | undefined {
  const trimmed = text.trim().toLowerCase();
  const scale = PERCENT.test(trimmed) ? 100 : 1;
  const value = Number(trimmed.replace(ANGLE, "").replace(PERCENT, ""));
  return Number.isFinite(value) ? value / scale : undefined;
}

/** `a b c` and its optional `/ d`, split. */
function splitAlpha(text: string): { readonly value: string; readonly alpha: string | undefined } {
  const [value = "", alpha] = text.split("/");
  return { value, alpha };
}

/** An alpha, `1` when the colour gave none. */
function alphaOf(text: string | undefined): number | undefined {
  if (text === undefined) return 1;
  const value = plain(text);
  return value === undefined ? undefined : clamp(value);
}

/** The numbers a part list reads to, or undefined when one part is not a number. */
function numbersOf(
  text: string,
  read: (one: string) => number | undefined,
): readonly number[] | undefined {
  const parts = text
    .trim()
    .split(/\s+/u)
    .filter((one) => one !== "");
  const values = parts.map(read);
  if (values.some((one) => one === undefined)) return undefined;
  return values.map((one) => one ?? 0);
}

/** The channels a colour body reads to, or undefined when it is not three numbers and an optional alpha. */
interface Channels {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly alpha: number;
}

/** One channel, `0` when the list is short. */
const channelAt = (numbers: readonly number[], index: number): number => numbers[index] ?? 0;

/** A body of `a b c` and an optional `/ alpha`, read in the reader the colour space wants. */
function channels(text: string, read: (one: string) => number | undefined): Channels | undefined {
  const { value, alpha } = splitAlpha(text);
  const numbers = numbersOf(value, read);
  const a = alphaOf(alpha);
  if (numbers === undefined) return undefined;
  if (numbers.length !== 3) return undefined;
  if (a === undefined) return undefined;
  return { r: channelAt(numbers, 0), g: channelAt(numbers, 1), b: channelAt(numbers, 2), alpha: a };
}

/** The fourth part of a comma-form colour, which is its alpha rather than a channel. */
const inlineAlpha = (parts: readonly string[]): string | undefined => parts[3];

/** The channel parts of a body, without a fourth part that carried the alpha. */
const channelParts = (parts: readonly string[]): string => parts.slice(0, 3).join(" ");

/** The three channels of a number list, or undefined when it is not three numbers. */
function threeOf(
  numbers: readonly number[] | undefined,
): readonly [number, number, number] | undefined {
  if (numbers === undefined) return undefined;
  if (numbers.length !== 3) return undefined;
  return [channelAt(numbers, 0), channelAt(numbers, 1), channelAt(numbers, 2)];
}

/** A body's channel text and its alpha text: the comma form's fourth number is the alpha. */
function splitRgbParts(
  body: string,
): { readonly channels: string; readonly alpha: string | undefined } | undefined {
  const { value, alpha } = splitAlpha(body.replaceAll(",", " "));
  const parts = value
    .trim()
    .split(/\s+/u)
    .filter((one) => one !== "");
  if (parts.length !== 3 && parts.length !== 4) return undefined;
  return { channels: channelParts(parts), alpha: alpha ?? inlineAlpha(parts) };
}

/** The channels of an `rgb()` or `rgba()` body, in the comma form or the slash form. */
function rgbBody(body: string): Rgba | undefined {
  const split = splitRgbParts(body);
  if (split === undefined) return undefined;
  const rgb = threeOf(numbersOf(split.channels, rgbNumber));
  const a = alphaOf(split.alpha);
  if (rgb === undefined) return undefined;
  if (a === undefined) return undefined;
  const [r, g, b] = rgb;
  return { r, g, b, a };
}

/** The sRGB of an `oklch()` body. */
function oklchBody(body: string): Rgba | undefined {
  const read = channels(body, plain);
  return read === undefined ? undefined : oklchToRgba(read.r, read.g, read.b, read.alpha);
}

/** An `srgb` body reads as the channels themselves, clamped. */
function srgbBody(rest: string): Rgba | undefined {
  const read = channels(rest, plain);
  return read === undefined
    ? undefined
    : { r: clamp(read.r), g: clamp(read.g), b: clamp(read.b), a: read.alpha };
}

/** A `display-p3` body reads through its own primaries. */
function p3Body(rest: string): Rgba | undefined {
  const read = channels(rest, plain);
  return read === undefined ? undefined : p3ToRgba(read.r, read.g, read.b, read.alpha);
}

/** The colour spaces `color()` accepts here, each with the reader its body wants. */
const SPACES = new Map<string, (body: string) => Rgba | undefined>([
  ["srgb", srgbBody],
  ["display-p3", p3Body],
]);

/** A `color()` body: a space name, then the channels. */
function colorBody(body: string): Rgba | undefined {
  const trimmed = body.trim();
  const at = trimmed.indexOf(" ");
  const space = trimmed.slice(0, at < 0 ? undefined : at);
  const reader = SPACES.get(space);
  if (reader === undefined) return undefined;
  return reader(trimmed.slice(at < 0 ? 0 : at + 1));
}

/** The digit count of a hex colour this reader accepts. */
const HEX_LENGTHS = new Set([3, 4, 6, 8]);

/** A hex channel: one digit doubled, or two digits as written, over 255. */
function hexAt(digits: string, at: number, step: number): number {
  const slice = digits.slice(at * step, at * step + step);
  return parseInt(step === 2 ? slice : slice + slice, 16) / 255;
}

/** Whether a hex body is one this reader accepts: hex digits only, of a length it reads. */
const isHex = (digits: string): boolean =>
  /^[0-9a-f]+$/iu.test(digits) && HEX_LENGTHS.has(digits.length);

/** The alpha of a hex colour: the fourth channel when it has one, `1` otherwise. */
const hexAlpha = (digits: string, step: number): number =>
  digits.length % 4 === 0 ? hexAt(digits, 3, step) : 1;

/** A hex colour: three, four, six or eight digits. */
function fromHex(text: string): Rgba | undefined {
  const digits = text.slice(1);
  if (!isHex(digits)) return undefined;
  const step = digits.length > 4 ? 2 : 1;
  return {
    r: hexAt(digits, 0, step),
    g: hexAt(digits, 1, step),
    b: hexAt(digits, 2, step),
    a: hexAlpha(digits, step),
  };
}

/** The functions a computed colour can arrive in, each with the reader its body wants. */
const FORMS = new Map<string, (body: string) => Rgba | undefined>([
  ["rgb", rgbBody],
  ["rgba", rgbBody],
  ["oklch", oklchBody],
  ["color", colorBody],
]);

/** The function call a colour arrives in: its name and its body, or undefined. */
function callOf(value: string): { readonly name: string; readonly body: string } | undefined {
  const match = /^([a-z0-9-]+)\((.*)\)$/u.exec(value);
  if (match === null) return undefined;
  return { name: match[1] ?? "", body: match[2] ?? "" };
}

/** A colour from any form the theme contract allows, or undefined when it is not one. */
export function parseColor(text: string): Rgba | undefined {
  const value = text.trim().toLowerCase();
  if (value.startsWith("#")) return fromHex(value);
  const call = callOf(value);
  if (call === undefined) return undefined;
  const reader = FORMS.get(call.name);
  return reader === undefined ? undefined : reader(call.body);
}

/** The WCAG 2 relative luminance of a colour: 0 for black, 1 for white. */
export function luminance(color: Rgba): number {
  const r = decode(clamp(color.r));
  const g = decode(clamp(color.g));
  const b = decode(clamp(color.b));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The contrast ratio between two colours: from 1 to 21. */
export function contrast(first: Rgba, second: Rgba): number {
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** `first` composited over `second`, the way a translucent theme colour lands on its background. */
export function over(first: Rgba, second: Rgba): Rgba {
  const a = first.a;
  const rest = 1 - a;
  return {
    r: first.r * a + second.r * rest,
    g: first.g * a + second.g * rest,
    b: first.b * a + second.b * rest,
    a: 1,
  };
}
