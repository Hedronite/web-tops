import type { EssentialMotion } from "../../config/types.ts";
import { resolvePackageEntry } from "../../lock/resolve.ts";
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
/** Load the Chromium probe lazily: its module carries the browser closures and is not a published .ts source. */
async function probeIn(cwd: string, selector: string): Promise<string> {
  const entry = resolvePackageEntry(cwd, "@playwright/test");
  if (entry === undefined) return "";
  const { engineProbe } = await import("./motion-probe.mjs");
  return engineProbe(entry, selector);
}
/**
 * The invalid `motion_allow` selectors, each checked once by the browser engine before any motion window opens
 * (WEB_TOPS.md section 7). Empty when every selector parses. The probe is injectable so a unit test never launches a
 * browser; the gate passes the real Chromium probe.
 */
export async function motionAllowProblems(
  cwd: string,
  entries: readonly EssentialMotion[],
  probe: SelectorProbe = (selector) => probeIn(cwd, selector),
): Promise<readonly string[]> {
  return checked(probe, entries);
}
