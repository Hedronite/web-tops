import { createRequire } from "node:module";
import { join } from "node:path";
import type { EssentialMotion } from "../../config/types.ts";
/** The selector probe: the page function that asks the browser to parse one selector, and its argument. */
export type SelectorProbe = (selector: string) => Promise<string>;
interface Launchable {
  launch: () => Promise<Launched>;
}
interface Launched {
  newPage: () => Promise<Probe>;
  close: () => Promise<void>;
}
interface Probe {
  evaluate: (ask: (selector: string) => string, selector: string) => Promise<string>;
}
interface Playwright {
  chromium: Launchable;
}
/** Whether a value carries a callable member: a module namespace is a callable, a page is an object. */
const carries = (value: unknown, key: string): boolean =>
  (typeof value === "object" || typeof value === "function") &&
  value !== null &&
  typeof Reflect.get(value, key) === "function";
/** A member of an object or a callable module namespace, or undefined for anything else. */
const memberOf = (value: unknown, key: string): unknown =>
  (typeof value === "object" || typeof value === "function") && value !== null
    ? Reflect.get(value, key)
    : undefined;
const isProbe = (value: unknown): value is Probe => carries(value, "evaluate");
const isLaunchable = (value: unknown): value is Launchable => carries(value, "launch");
const isPlaywright = (value: unknown): value is Playwright =>
  isLaunchable(memberOf(value, "chromium"));
/** The DOM the probe runs in: this module runs in Node, and only the page function sees it. */
declare const document: { readonly querySelector: (selector: string) => unknown };
/** The browser's own answer for one selector: empty when Chromium parses it, else the engine's message. */
const engineProbe =
  (cwd: string) =>
  async (selector: string): Promise<string> => {
    const load = createRequire(join(cwd, "package.json"));
    const loaded: unknown = load("@playwright/test");
    // No Playwright or no browser: the rendered layer's environment check owns that, not the config.
    if (!isPlaywright(loaded)) return "";
    const browser = await loaded.chromium.launch();
    try {
      const page = await browser.newPage();
      if (!isProbe(page)) return "";
      return await page.evaluate((asked) => {
        try {
          document.querySelector(asked);
          return "";
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      }, selector);
    } finally {
      await browser.close();
    }
  };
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
  probe: SelectorProbe = engineProbe(cwd),
): Promise<readonly string[]> {
  return entries.length === 0 ? [] : checked(probe, entries);
}
