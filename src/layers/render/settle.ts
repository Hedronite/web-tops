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
