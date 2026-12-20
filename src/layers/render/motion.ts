/** Media and canvas judging on the readings one render took: Node-side, so Stryker mutates it. */
import { paintedFrame } from "./region.ts";
import type { Frame } from "./region.ts";
/** The steps in which a canvas's one change may fall: a scene's first frame can pass into the second. */
export const FIRST_PAINT_STEPS = 2;
/** The last steps of the window: a change seen inside this many is still going. */
export const TRAILING_STEPS = 4;
export interface MediaState {
  readonly kind?: string;
  readonly draws?: number;
  readonly pixels?: unknown;
  readonly painted?: boolean;
  readonly moved?: boolean;
  readonly clock?: unknown;
  readonly own?: number;
}
export interface MediaElement {
  readonly selector: string;
  readonly kind: string;
  readonly allow?: unknown;
}
export interface OffscreenFacts {
  readonly selector: string;
  readonly kind: string;
  readonly backend: string | null;
  readonly adapter: unknown;
  readonly allow?: unknown;
  readonly offscreen: true;
  readonly painted: boolean;
  readonly changed: boolean;
}
export interface CappedFacts {
  readonly selector: string;
  readonly kind: string;
  readonly backend: string | null;
  readonly adapter: null;
  readonly allow?: unknown;
  readonly painted: false;
  readonly changed: false;
  readonly capped: true;
}
/** The steps (the first is 1) at which a series differs from the reading before it. */
const changed = <T>(
  before: T | undefined,
  one: T | undefined,
  differs: (before: T, after: T) => boolean,
): boolean => before !== undefined && one !== undefined && differs(before, one);
export function stepsOf<T>(
  series: readonly T[],
  differs: (before: T, after: T) => boolean,
): number[] {
  const steps: number[] = [];
  if (series.length < 2) return steps;
  let at = 1;
  while (at !== series.length) {
    if (changed(series[at - 1], series[at], differs)) steps.push(at);
    at += 1;
  }
  return steps;
}
/** The readings after which an element's own activity had risen; reading 0 follows the window's opening. */
export function ownRises(
  opening: readonly (MediaState | undefined)[],
  states: readonly (readonly (MediaState | undefined)[])[],
  index: number,
): ReadonlySet<number> {
  const series = [opening, ...states].map((one) => one[index]?.own ?? 0);
  return new Set(series.slice(1).flatMap((count, at) => (count > (series[at] ?? 0) ? [at] : [])));
}
/** The change first seen at a step is the element's own if it did something in that step or the one before. */
export const owned = (steps: readonly number[], rises: ReadonlySet<number>): boolean =>
  steps.length > 0 && steps.every((step) => rises.has(step - 1) || rises.has(step));
/** A canvas or video may change once only when its own activity made the change. */
export const judgedChange = (
  steps: readonly number[],
  rises: ReadonlySet<number>,
  total: number,
): boolean =>
  owned(steps, rises)
    ? movesAgain(steps)
    : steps.length > 1 || (steps.length === 1 && !settlesEarly(steps, false, total));
export function movesAgain(steps: readonly number[]): boolean {
  return steps.length > 1 || Number(steps.at(0)) > FIRST_PAINT_STEPS;
}
/** A video ran when it played at any sample, or its clock stepped. */
export const videoRan = (series: readonly MediaState[]): boolean =>
  series.some((one, at) => one.moved === true || (at > 0 && one.clock !== series[at - 1]?.clock));
/** A 2d canvas ran when its pixels stepped; any other canvas ran when it drew more. */
export function canvasRan(
  series: readonly MediaState[],
  backend: string | null,
): { readonly painted: boolean; readonly changed: boolean } {
  if (backend !== "2d") {
    const draws = series.map((one) => one.draws ?? 0);
    const drew = stepsOf(draws, (before, after) => after > before);
    return { painted: (draws.at(-1) ?? 0) > 0, changed: movesAgain(drew) };
  }
  const pixels = series.map((one) => one.pixels);
  const shown = series.some((one) => one.painted === true);
  const moved = stepsOf(pixels, (before, after) => before !== after);
  return { painted: shown, changed: movesAgain(moved) };
}
/** A frame counts as painted when it holds more than one colour, and a webgl canvas only after it drew. */
export const drawnAndColoured = (frames: readonly Frame[], draws: number | null): boolean => {
  const coloured = frames.some((frame) => paintedFrame(frame));
  return draws === null ? coloured : draws > 0 && coloured;
};
/** A video passes unless it plays or its clock steps; a canvas is read by its pixels or its draw count. */
export function offscreenByKind(
  element: MediaElement,
  backend: string | null,
  adapter: unknown,
  series: readonly MediaState[],
): OffscreenFacts {
  const base = {
    selector: element.selector,
    kind: element.kind,
    backend,
    adapter,
    allow: element.allow,
    offscreen: true as const,
  };
  const last = series.at(-1);
  if (last === undefined) return { ...base, painted: false, changed: false };
  if (last.kind === "video") return { ...base, painted: true, changed: videoRan(series) };
  return { ...base, ...canvasRan(series, backend) };
}
/** A canvas past the cap the window watches is named and never read as still. */
export const cappedFact = (
  beyond: MediaElement & { readonly backend: string | null },
): CappedFacts => ({
  selector: beyond.selector,
  kind: beyond.kind,
  backend: beyond.backend,
  adapter: null,
  allow: beyond.allow,
  painted: false,
  changed: false,
  capped: true,
});
/** The distinct steps that changed anything, in order. */
export const changedSteps = (boxes: readonly { readonly last: number }[]): number[] =>
  [...new Set(boxes.map((one) => one.last))].sort((one, other) => one - other);
const within = (step: number, total: number): boolean => step <= 1 && step < total - TRAILING_STEPS;
/** A region settles only on one change, seen at the first step, quiet for the trailing four. */
export const settlesEarly = (
  steps: readonly number[],
  runningAtEnd: boolean,
  total: number,
): boolean => !runningAtEnd && steps.length === 1 && within(steps[0] ?? Infinity, total);

/** The motion window the rig watches, and the samples it takes inside it (WEB_TOPS.md section 7). */
export const MOTION_WINDOW_MS = 2000;
export const MOTION_SAMPLES = 11;
export const MOTION_MAX_MEDIA = 8;

/** The emulated colour scheme a cell asks for: an object scheme's color_scheme, or a media theme's scheme. */
export const colorSchemeOf = (
  theme: {
    readonly mechanism: string;
    readonly scheme: string;
    readonly colorScheme?: "light" | "dark";
  } | null,
): string | undefined => {
  if (theme === null) return undefined;
  if (theme.colorScheme !== undefined) return theme.colorScheme;
  return theme.mechanism === "media" ? theme.scheme : undefined;
};

/** The Playwright context colour scheme a cell asks for, when it has one. */
export const colorScheme = (
  theme: {
    readonly mechanism: string;
    readonly scheme: string;
    readonly colorScheme?: "light" | "dark";
  } | null,
): { readonly colorScheme?: string } => {
  const scheme = colorSchemeOf(theme);
  return scheme === undefined ? {} : { colorScheme: scheme };
};

/** The optional Chromium args a parity run asks for: empty launches the default browser. */
export const launchArgsOf = (raw: string | undefined): { readonly args?: readonly string[] } => {
  if (raw === undefined || raw.trim() === "") return {};
  return { args: raw.trim().split(/\s+/u) };
};
