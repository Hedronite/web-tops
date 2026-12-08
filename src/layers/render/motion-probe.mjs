import { createRequire } from "node:module";
import { join } from "node:path";
/**
 * The selector probe: the page expression that asks the browser to parse one selector, and its argument.
 * This lives beside the browser-injected closures because it launches Chromium; the Node-side decision code stays
 * in `motion-allow.ts`, where mutation and unit tests can reach it.
 */
const expressionOf = (selector) =>
  `(() => { try { document.querySelector(${JSON.stringify(selector)}); return ""; } catch (error) { return error instanceof Error ? error.message : String(error); } })()`;
const carries = (value, key) =>
  (typeof value === "object" || typeof value === "function") &&
  value !== null &&
  typeof Reflect.get(value, key) === "function";
const memberOf = (value, key) =>
  (typeof value === "object" || typeof value === "function") && value !== null
    ? Reflect.get(value, key)
    : undefined;
const isLaunchable = (value) => carries(value, "launch");
const isPlaywright = (value) => isLaunchable(memberOf(value, "chromium"));
/** Ask the browser installed for `cwd` whether it parses one selector. */
export async function engineProbe(cwd, selector) {
  const load = createRequire(join(cwd, "package.json"));
  const loaded = load("@playwright/test");
  // No Playwright or no browser: the rendered layer's environment check owns that, not the config.
  if (!isPlaywright(loaded)) return "";
  const browser = await loaded.chromium.launch();
  try {
    const page = await browser.newPage();
    return String(await page.evaluate(expressionOf(selector)));
  } finally {
    await browser.close();
  }
}
