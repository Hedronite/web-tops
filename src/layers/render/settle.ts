import type { SettleSettings } from "./types.ts";
/** The network must have been quiet this long before a render counts (WEB_TOPS.md section 7). */
export const QUIET_MS = 500;
/** Two equal layout samples in a row are a stable layout. */
export const STABLE_SAMPLES = 2;
/** How far apart those samples are taken. */
export const SAMPLE_MS = 100;
/** A render that has not settled by then is unsettled, and its cell is not evaluated. */
export const SETTLE_TIMEOUT_MS = 15_000;
/** The whole driver run may take this long before it is stopped, with the browser it started. */
export const RENDER_TIMEOUT_MS = 600_000;
/** The settle rule of section 7, as the driver receives it. */
export function settleSettings(): SettleSettings {
  return {
    quietMs: QUIET_MS,
    stableSamples: STABLE_SAMPLES,
    sampleMs: SAMPLE_MS,
    timeoutMs: SETTLE_TIMEOUT_MS,
  };
}
/** The facts two renders of one cell must share, with the label a disagreement uses. */
export const SHARED: readonly (readonly [string, string])[] = [
  ["hash", "layout"],
  ["elements", "elements"],
  ["scrollWidth", "scrollWidth"],
  ["scrollHeight", "scrollHeight"],
];
/** A render's facts: the four shared fields, whatever else the sample carried, and whether it settled. */
export interface RenderFact {
  readonly hash: number;
  readonly elements: number;
  readonly scrollWidth: number;
  readonly scrollHeight: number;
  readonly clientWidth: number;
  readonly clientHeight: number;
  readonly settled: boolean;
  readonly fonts?: string;
  readonly [key: string]: unknown;
}
/** A network tracker's reading: requests in flight, and when the last one landed. */
export interface QuietState {
  readonly inFlight: number;
  readonly last: number;
}
export const sameLayout = (left: RenderFact, right: RenderFact): boolean =>
  SHARED.every(([key]) => Reflect.get(left, key) === Reflect.get(right, key));
/** How many samples in a row the layout has held: 0 when it moved, else one more than before. */
export const nextStable = (
  previous: RenderFact | null,
  sample: RenderFact,
  stable: number,
): number => (previous !== null && sameLayout(previous, sample) ? stable + 1 : 0);
export const quiet = (state: QuietState, quietMs: number): boolean =>
  state.inFlight === 0 && Date.now() - state.last >= quietMs;
export const ready = (
  sample: RenderFact,
  stable: number,
  state: QuietState,
  settings: { readonly quietMs: number; readonly stableSamples: number },
): boolean =>
  sample.fonts === "loaded" && quiet(state, settings.quietMs) && stable >= settings.stableSamples;
/** A response with no answer is status 0, never a fake success. */
export const statusOf = (response: { status(): number } | null): number =>
  response === null ? 0 : response.status();
const pairOf = (
  facts: readonly RenderFact[],
): { readonly first: RenderFact; readonly second: RenderFact } | undefined => {
  const [first, second] = facts;
  return facts.length === 2 && first !== undefined && second !== undefined
    ? { first, second }
    : undefined;
};
/** Two renders agree when both settled and their shared facts match. */
export function agreedFacts(facts: readonly RenderFact[]): boolean {
  const pair = pairOf(facts);
  if (pair === undefined) return false;
  return pair.first.settled && pair.second.settled && sameLayout(pair.first, pair.second);
}
/** Which of the two renders' shared facts differ, named for the finding. */
export function signatureDiffs(facts: readonly RenderFact[]): string[] {
  const pair = pairOf(facts);
  if (pair === undefined) return [];
  const { first, second } = pair;
  return SHARED.flatMap(([key, label]) =>
    Reflect.get(first, key) === Reflect.get(second, key)
      ? []
      : [`${label} ${String(Reflect.get(first, key))} vs ${String(Reflect.get(second, key))}`],
  );
}
/** Why two renders of one cell disagree: which did not settle, or what differs between them. */
export function disagreement(facts: readonly RenderFact[], timeoutMs: number): string {
  const unsettled = facts.filter((one) => !one.settled).length;
  if (unsettled > 0) {
    return `${String(unsettled)} of ${String(facts.length)} renders did not settle within ${String(timeoutMs)} ms`;
  }
  const diffs = signatureDiffs(facts);
  return `its two renders disagree (${diffs.length === 0 ? "fonts or network differed" : diffs.join(", ")})`;
}
/** What one render saw per cell rather than per render: the walk, the motion window and the contrast trace. */
export function singlesOf(render: {
  readonly focus?: unknown;
  readonly motion?: unknown;
  readonly contrast?: unknown;
}): Readonly<Record<string, unknown>> {
  return {
    ...(render.focus === undefined ? {} : { focus: render.focus }),
    ...(render.motion === undefined ? {} : { motion: render.motion }),
    ...(render.contrast === undefined ? {} : { contrast: render.contrast }),
  };
}
