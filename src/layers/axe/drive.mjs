// Loads each page in headless Chromium and runs axe on it, with the options the gate passes. Playwright and axe are
// the project's own copies, named by the request: they are tools the project installs, not dependencies of the kit.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, join } from "node:path";
import process from "node:process";

const request = JSON.parse(readFileSync(process.argv[2], "utf8"));
const projectLoad = createRequire(join(request.cwd, "package.json"));
const load = (tool) =>
  isAbsolute(tool) ? createRequire(import.meta.url)(tool) : projectLoad(tool);
const { chromium } = load(request.tools.playwright);
const AxeBuilder = load(request.tools.axe).default;

const MIN_TARGET = 24;
const TARGET_RULE = "target-size";

const trimmed = ({ id, impact, help, nodes }) => ({
  id,
  impact,
  help,
  nodes: nodes.map(({ target }) => ({ target })),
});

/** Axe's node target as one string, for deduping custom target-size findings. */
const targetKey = (target) => JSON.stringify(target);

/** Runs in the page: W-44 target-size the axe spacing exception can miss (serialized by Playwright). */
function measureTargetsInPage(min) {
  const g = globalThis;
  const inlineParents = new Set(["P", "LI", "SPAN", "TD", "DD"]);
  const selector =
    'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [tabindex]:not([tabindex="-1"])';

  function isHidden(style) {
    if (style.display === "none") return true;
    if (style.visibility === "hidden") return true;
    return style.opacity === "0";
  }

  function isVisible(element) {
    if (isHidden(g.getComputedStyle(element))) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function isInlineLink(element) {
    if (element.tagName !== "A") return false;
    if (!element.hasAttribute("href")) return false;
    const parent = element.parentElement;
    return parent !== null && inlineParents.has(parent.tagName);
  }

  function targetName(element) {
    if (element.id !== "") return `#${element.id}`;
    const aria = element.getAttribute("aria-label");
    if (aria !== null && aria !== "")
      return `${element.tagName.toLowerCase()}[aria-label="${aria}"]`;
    return element.tagName.toLowerCase();
  }

  function boxOf(element) {
    const rect = element.getBoundingClientRect();
    return {
      element,
      width: rect.width,
      height: rect.height,
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
    };
  }

  function fitsTarget(box) {
    return box.width >= min && box.height >= min;
  }

  function labelFits(control) {
    const label = control.closest("label");
    return label instanceof g.HTMLElement ? fitsTarget(boxOf(label)) : false;
  }

  function passesTargetLaw(control, box) {
    return isInlineLink(control) || labelFits(control) || fitsTarget(box);
  }

  function violationFor(control) {
    const box = boxOf(control);
    if (passesTargetLaw(control, box)) return null;
    return {
      target: [targetName(control)],
      impact: "serious",
      help: "Target has insufficient size (24×24 CSS px)",
    };
  }

  const controls = [...g.document.querySelectorAll(selector)].filter(isVisible);
  return controls.map((control) => violationFor(control)).filter((one) => one !== null);
}

/** The interactive controls W-44 measures, and the inline links the law exempts. */
async function renderedTargetSize(page) {
  return page.evaluate(measureTargetsInPage, MIN_TARGET);
}

function mergeTargetSize(violations, rendered) {
  const seen = new Set(
    violations
      .flatMap((one) => (one.id === TARGET_RULE ? one.nodes : []))
      .map((node) => targetKey(node.target)),
  );
  const extra = rendered
    .filter((one) => !seen.has(targetKey(one.target)))
    .map((one) => ({
      id: TARGET_RULE,
      impact: one.impact,
      help: one.help,
      nodes: [{ target: one.target }],
    }));
  return extra.length === 0 ? violations : [...violations, ...extra];
}

async function gotoPage(page, url) {
  try {
    return await page.goto(url, { waitUntil: "networkidle" });
  } catch {
    return await page.goto(url, { waitUntil: "load" });
  }
}

// A page the server did not serve is reported by its status and not judged: an error page is not the route.
async function judge(page, url) {
  const response = await gotoPage(page, url);
  const status = response.status();
  if (status >= 400) {
    return { status };
  }
  const found = await new AxeBuilder({ page }).options(request.options).analyze();
  const rendered = await renderedTargetSize(page);
  const violations = mergeTargetSize(found.violations.map(trimmed), rendered);
  return {
    status,
    violations,
    incomplete: found.incomplete.map(trimmed),
  };
}

async function visit(browser, url) {
  const context = await browser.newContext({ viewport: request.viewport });
  try {
    return await judge(await context.newPage(), url);
  } finally {
    await context.close();
  }
}

// The browser is closed whatever happens, so a failed page never leaves one running.
async function visitAll() {
  const browser = await chromium.launch();
  try {
    const results = [];
    for (const url of request.urls) {
      results.push(await visit(browser, url));
    }
    return results;
  } finally {
    await browser.close();
  }
}

try {
  process.stdout.write(JSON.stringify(await visitAll()));
} catch (error) {
  // The message, not the stack: it says what to fix, such as a browser that is not installed.
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
