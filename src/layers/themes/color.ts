import { converter, parse } from "culori";

/** A colour as the browser would compute it: three channels in sRGB, 0 to 1, and an alpha, 0 to 1. */
export interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

/** culori's sRGB converter, which already clamps what the display cannot show. */
const toRgb = converter("rgb");

/**
 * A colour from any form the theme contract allows, or undefined when it is not one: `oklch()`,
 * `color(display-p3 …)`, `color(srgb …)`, `rgb()`/`rgba()` and hex, all with alpha, read by the
 * library the kit pins for exactly this (section 2).
 */
export function parseColor(text: string): Rgba | undefined {
  const parsed = safely(() => parse(text.trim()));
  if (parsed === undefined) return undefined;
  const rgb = toRgb(parsed);
  return { r: clamp(rgb.r), g: clamp(rgb.g), b: clamp(rgb.b), a: alphaOf(text, rgb.alpha) };
}

/** The text with every run of whitespace removed, so a colour can be read without spacing. */
const squeezed = (text: string): string => text.replaceAll(/\s+/gu, "");

/** Whether the text declares `none` as its alpha: transparent, where a colour that declares none is opaque. */
const noneAlpha = (text: string): boolean => squeezed(text.toLowerCase()).endsWith("/none)");

/** A colour's alpha: 0 for a `none` alpha (CSS Color 4, section 4.4), 1 when none is declared, else its value. */
function alphaOf(text: string, alpha: number | undefined): number {
  if (noneAlpha(text)) return 0;
  if (alpha === undefined) return 1;
  return clamp(alpha);
}

/**
 * What sRGB can show: the browser clamps what a wider gamut asks for, and a CSS Color 4 `none`
 * channel, which the library leaves undefined on an rgb colour, reads as zero (section 4.4).
 */
const clamp = (value: number): number =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;

/** A parse the library answers with a value, or refuses by throwing, read as undefined. */
function safely(read: () => ReturnType<typeof parse>): ReturnType<typeof parse> {
  try {
    return read();
  } catch {
    return undefined;
  }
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

/** The WCAG 2 relative luminance of a colour: 0 for black, 1 for white. */
export function luminance(color: Rgba): number {
  const channel = (value: number): number =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

/** The contrast ratio between two colours: from 1 to 21. */
export function contrast(first: Rgba, second: Rgba): number {
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
