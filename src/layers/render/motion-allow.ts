import type { EssentialMotion } from "../../config/types.ts";
import { engineProbe } from "./motion-probe.mjs";
/** The selector probe: the page function that asks the browser to parse one selector, and its argument. */
export type SelectorProbe = (selector: string) => Promise<string>;
/** One invalid entry, worded as the config error the gate prints: the entry, and the engine's own message. */
const problemOf = (at: number, entry: EssentialMotion, answer: string): string =>
  `layers.rendered.motion_allow[${String(at)}].selector: "${entry.selector}" is not a CSS selector (${answer})`;
const checked = async (
  probe: SelectorProbe,
  entries: readonly EssentialMotion[],
): Promise<readonly string[]> => {
  const problems: string[] = [];
  for (const [at, entry] of entries.entries()) {
    const answer = await probe(entry.selector);
    if (answer !== "") problems.push(problemOf(at, entry, answer));
  }
  return problems;
};
/**
 * The invalid `motion_allow` selectors, each checked once by the browser engine before any motion window opens
 * (WEB_TOPS.md section 7). Empty when every selector parses. The probe is injectable so a unit test never launches a
 * browser; the gate passes the real Chromium probe.
 */
export async function motionAllowProblems(
  cwd: string,
  entries: readonly EssentialMotion[],
  probe: SelectorProbe = (selector) => engineProbe(cwd, selector),
): Promise<readonly string[]> {
  return checked(probe, entries);
}
