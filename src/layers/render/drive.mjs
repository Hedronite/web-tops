// Renders each cell of the matrix twice and reports what settled (WEB_TOPS.md section 7): fonts loaded, network quiet
// and layout stable. Playwright is the project's own copy, named by the request: it is a tool the project installs, not
// a dependency of the kit. The layout signature is offsetLeft/offsetTop/offsetWidth/offsetHeight of every element, so a
// transform or opacity animation does not make a settled page disagree with itself.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import process from "node:process";
import { URL } from "node:url";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";

const request = JSON.parse(readFileSync(process.argv[2], "utf8"));
const load = createRequire(join(request.cwd, "package.json"));
const { chromium } = load(request.tools.playwright);
const SETTLE = request.settle;
/** Pixels a keyboard-reachable element's region is padded by, so a ring drawn outside its box is compared too. */
const FOCUS_PAD = 4;
/** Elements that take focus but hold content the walk does not enter (WEB_TOPS.md section 7). */
export const FOCUS_FRAME_TAGS = ["iframe", "frame", "object", "embed"].map((one) =>
  one.toUpperCase(),
);
/** A walk that has not come back to its start after this many Tabs is a trap, not a pass (W-45). */
const FOCUS_MAX_TABS = 200;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** The facts two renders must share, with the label a finding gives them. */
const SHARED = [
  ["hash", "layout"],
  ["elements", "elements"],
  ["scrollWidth", "scrollWidth"],
  ["scrollHeight", "scrollHeight"],
];

/** The layout signature of the page, and whether its fonts are loaded. */
const snapshot = async (page) => ({
  ...(await page.evaluate(() => {
    let hash = 2166136261;
    const mix = (value) => {
      hash = Math.imul(hash ^ (value | 0), 16777619) >>> 0;
    };
    const all = document.querySelectorAll("*");
    for (const element of all) {
      if (element instanceof HTMLElement) {
        mix(element.offsetLeft);
        mix(element.offsetTop);
        mix(element.offsetWidth);
        mix(element.offsetHeight);
      }
    }
    const root = document.documentElement;
    return {
      hash,
      elements: all.length,
      scrollWidth: root.scrollWidth,
      scrollHeight: root.scrollHeight,
      clientWidth: root.clientWidth,
      clientHeight: root.clientHeight,
    };
  })),
  fonts: await page.evaluate(() => document.fonts.status),
});

/** Requests in flight, and when the last one landed: what "the network is quiet" is read from. */
function track(page) {
  const state = { inFlight: 0, last: Date.now() };
  const landed = () => {
    state.inFlight = Math.max(0, state.inFlight - 1);
    state.last = Date.now();
  };
  page.on("request", () => {
    state.inFlight += 1;
    state.last = Date.now();
  });
  page.on("requestfinished", landed);
  page.on("requestfailed", landed);
  return state;
}

/** The elements that reach past the viewport, widest first, each with the exempt selector that covers it. */
const overflowOf = async (page, exempt) =>
  page.evaluate(
    (selectors) => {
      const pathOf = (element) => {
        const id = element.id === "" ? "" : `#${element.id}`;
        const classes =
          element.classList.length === 0 ? "" : `.${[...element.classList].slice(0, 2).join(".")}`;
        return `${element.tagName.toLowerCase()}${id}${classes}`;
      };
      const exemptFor = (element) => {
        const found = selectors.find((selector) => element.closest(selector) !== null);
        return found === undefined ? null : found;
      };
      const width = document.documentElement.clientWidth;
      const rows = [];
      for (const element of document.querySelectorAll("body *")) {
        const rect = element.getBoundingClientRect();
        if (rect.width === 0 || rect.right <= width + 1) continue;
        rows.push({
          selector: pathOf(element),
          right: Math.round(rect.right),
          width: Math.round(rect.width),
          exempt: exemptFor(element),
        });
      }
      return rows.sort((left, right) => right.right - left.right).slice(0, 8);
    },
    exempt.map((entry) => entry.selector),
  );

const sameLayout = (left, right) => SHARED.every(([key]) => left[key] === right[key]);
/** How many samples in a row the layout has held: 0 when it moved, else one more than before. */
const nextStable = (previous, sample, stable) =>
  previous !== null && sameLayout(previous, sample) ? stable + 1 : 0;
const quiet = (state) => state.inFlight === 0 && Date.now() - state.last >= SETTLE.quietMs;
const ready = (sample, stable, state) =>
  sample.fonts === "loaded" && quiet(state) && stable >= SETTLE.stableSamples;

/** Samples the page until it settles, or reports what was there when the time ran out. */
async function settleTo(page, started) {
  const state = track(page);
  let previous = null;
  let stable = 0;
  while (Date.now() - started < SETTLE.timeoutMs) {
    const sample = await snapshot(page);
    stable = nextStable(previous, sample, stable);
    if (ready(sample, stable, state)) return { sample, settled: true, inFlight: state.inFlight };
    previous = sample;
    await sleep(SETTLE.sampleMs);
  }
  return { sample: await snapshot(page), settled: false, inFlight: state.inFlight };
}

/**
 * The theme, applied before the page's own scripts run: an attribute or a class on `<html>`, never for `media`, which the
 * context's `colorScheme` carries. An init script runs before the document has an element, so the attribute or class
 * cannot be set outright: the parser inserts `<html>`, runs a microtask checkpoint, and only then runs the page's first
 * script, so a child-list observer fires in time. The `readystatechange` path is the backstop.
 */
async function applyTheme(context, theme) {
  if (theme === null || theme.mechanism === "media") return;
  await context.addInitScript(
    ({ mechanism, name, scheme }) => {
      const apply = () => {
        const root = document.documentElement;
        if (root === null) return false;
        if (mechanism === "attribute") root.setAttribute(name, scheme);
        else root.classList.add(`${name}-${scheme}`);
        return true;
      };
      if (apply()) return;
      const observer = new MutationObserver(() => {
        if (apply()) observer.disconnect();
      });
      observer.observe(document, { childList: true, subtree: true });
      document.addEventListener("readystatechange", () => {
        if (apply()) observer.disconnect();
      });
    },
    { mechanism: theme.mechanism, name: theme.name, scheme: theme.scheme },
  );
}

const colorScheme = (theme) =>
  theme !== null && theme.mechanism === "media" ? { colorScheme: theme.scheme } : {};

/**
 * The page-side helpers the walk shares: the deepest focused element (descending through shadow roots), the name a
 * finding points at, and an identity index so two elements that print the same path are never confused.
 */
const FOCUS_HELPERS = () => {
  const nested = (node) => {
    if (node === null || node === undefined) return null;
    return node.shadowRoot == null ? null : node.shadowRoot.activeElement;
  };
  const deepest = (element) => {
    let node = element;
    let inner = nested(node);
    while (inner !== null) {
      node = inner;
      inner = nested(node);
    }
    return node;
  };
  /** The name: the id when there is one, else the tag with its place among its siblings, so names are distinct. */
  /** One step of a path: the id when it has one, else its place among its same-tag siblings. */
  /** The place an element takes among its same-tag siblings, counted over its parent node (a shadow root included). */
  function nthOf(node) {
    const parent = node.parentNode;
    const siblings = [...(parent?.children ?? [])].filter((one) => one.tagName === node.tagName);
    return `:nth-of-type(${String(siblings.indexOf(node) + 1)})`;
  }
  /** The id an element carries, when it is unique in its own root: a shadow-scoped id names nothing outside it. */
  function uniqueId(node) {
    if (node.id === "") return null;
    const escaped = globalThis.CSS.escape(node.id);
    const same = [...node.getRootNode().querySelectorAll(`[id="${escaped}"]`)];
    return same.length === 1 ? `#${node.id}` : null;
  }
  /** One step: the id when it is unique in its root, else the tag with its place among its siblings. */
  function stepOf(node) {
    const tag = node.tagName.toLowerCase();
    return `${tag}${uniqueId(node) ?? nthOf(node)}`;
  }
  const named = (node) => uniqueId(node) !== null;
  /** A node's root, which is a shadow root when the element sits inside one and the document otherwise. */
  const rootOf = (node) => node.getRootNode();
  /** The steps from a node up to the nearest ancestor with a unique id, or to the root it lives in. */
  const climbs = (cursor, root) =>
    cursor.parentNode !== null && cursor.parentNode !== root && cursor.tagName !== "BODY";
  function stepsOf(node) {
    const root = rootOf(node);
    const steps = [stepOf(node)];
    if (named(node)) return steps;
    let cursor = node;
    while (climbs(cursor, root)) {
      cursor = cursor.parentNode;
      steps.unshift(stepOf(cursor));
      if (named(cursor)) return steps;
    }
    return steps;
  }
  /** A name unique in the document: at any depth inside a shadow root, the host's name comes first. */
  function scopedName(node) {
    const root = rootOf(node);
    const steps = stepsOf(node).join(" > ");
    if (root instanceof globalThis.ShadowRoot) return `${scopedName(root.host)} >> ${steps}`;
    return steps;
  }
  const name = (node) => scopedName(node);
  const index = (node) => {
    const seen = globalThis.__wtSeen ?? [];
    globalThis.__wtSeen = seen;
    const found = seen.indexOf(node);
    return found === -1 ? seen.push(node) - 1 : found;
  };
  const isFrame = (node, tags) => tags.includes(node.tagName);
  /**
   * Where focus is: the resolved element, "body" when the active element is the body, or "none" when the document lost
   * it. Read in one pass so the walk never compares a stale activeElement with a fresh hasFocus.
   */
  function spot() {
    const node = deepest(document.activeElement);
    if (node !== null && node !== document.body) return { kind: "element", node };
    return document.hasFocus() ? { kind: "body" } : { kind: "none" };
  }
  globalThis.__wt = { deepest, name, index, isFrame, spot, held: null };
};
/**
 * Whether the focused element carries a closed shadow root, read with a read-only CDP call: the DOM is described, never
 * changed, and focus is untouched. Chromium is the only browser the rig runs.
 */
async function insideClosedRoot(session) {
  if (session === undefined) return false;
  const found = await session.send("Runtime.evaluate", {
    expression: "globalThis.__wt.deepest(document.activeElement)",
    returnByValue: false,
  });
  const objectId = found.result.objectId;
  if (objectId === undefined) return false;
  const described = await session.send("DOM.describeNode", { objectId, pierce: true, depth: 1 });
  const roots = described.node.shadowRoots ?? [];
  return roots.some((root) => root.shadowRootType === "closed");
}
/** The element focus is on, its identity index, its box, and the style that only ever explains a finding. */
const focusedNow = (page) =>
  page.evaluate((tags) => {
    const found = globalThis.__wt.spot();
    if (found.kind !== "element") return { kind: found.kind };
    const node = found.node;
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    // Chromium focuses a scroll box at tabIndex -1: an overflow that lets it scroll, with something to scroll.
    const scrollable = () => {
      const moves = (overflow, room) => (overflow === "auto" || overflow === "scroll") && room > 0;
      return (
        moves(style.overflowY, node.scrollHeight - node.clientHeight) ||
        moves(style.overflowX, node.scrollWidth - node.clientWidth)
      );
    };
    return {
      kind: "element",
      tabIndex: node.tabIndex,
      contentEditable: node.isContentEditable === true,
      scroller: scrollable(),
      path: globalThis.__wt.name(node),
      index: globalThis.__wt.index(node),
      frame: globalThis.__wt.isFrame(node, tags),
      box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      outline: `${style.outlineStyle} ${style.outlineWidth}`,
      boxShadow: style.boxShadow,
    };
  }, FOCUS_FRAME_TAGS);
/** The region to compare: the element's box grown by the padding, clamped to the viewport it is painted in. */
function clipOf(box, viewport) {
  const left = Math.max(0, Math.floor(box.x - FOCUS_PAD));
  const top = Math.max(0, Math.floor(box.y - FOCUS_PAD));
  const right = Math.min(viewport.width, Math.ceil(box.x + box.width + FOCUS_PAD));
  const bottom = Math.min(viewport.height, Math.ceil(box.y + box.height + FOCUS_PAD));
  return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}
/**
 * A screenshot of the region. The caret is left as the page paints it: the walk hides it with a stylesheet it adopts
 * itself, because the screenshot's own caret handling writes to the focused element's style attribute.
 */
const shotOf = async (page, clip) =>
  PNG.sync.read(await page.screenshot({ clip, timeout: SETTLE.timeoutMs, caret: "initial" }));
/** The rule that hides the caret. The id chain gives it a specificity no author rule and no class of element beats. */
const CARET_RULE = `*${Array.from({ length: 8 }, (_unused, one) => `:not(#wt-z${String(one + 1)})`).join("")} { caret-color: transparent !important; }`;
/** Hold the element the keyboard just focused and blur it, so the same region can be compared unfocused. */
const blurHeld = (page) =>
  page.evaluate(() => {
    const node = globalThis.__wt.deepest(document.activeElement);
    if (node === null) return false;
    globalThis.__wt.held = node;
    node.blur();
    return true;
  });
/** Put focus back where the walk had it, so the next Tab continues from the same place in the tab order. */
const refocusHeld = (page) =>
  page.evaluate(() => {
    const held = globalThis.__wt.held;
    if (typeof held?.focus !== "function") return false;
    held.focus();
    return true;
  });
/** Where focus sits after the blur and refocus, by identity: the walk refuses when it is not the element it measured. */
const refocusIndex = (page) =>
  page.evaluate(() => {
    const node = globalThis.__wt.deepest(document.activeElement);
    return node === null || node === document.body ? null : globalThis.__wt.index(node);
  });
/** How many pixels of the element's region change when it takes focus: the indicator, measured, never inferred. */
async function focusPixels(page, clip) {
  const focused = await shotOf(page, clip);
  if (!(await blurHeld(page))) return 0;
  const blurred = await shotOf(page, clip);
  await refocusHeld(page);
  return pixelmatch(focused.data, blurred.data, null, focused.width, focused.height);
}
/** True when the keyboard has come back to the element the walk started from: the whole tab order was walked. */
const sameElement = (one, other) => other !== undefined && one === other;
/**
 * What one Tab did: a step on the document itself is not an element, so the walk keeps going (the browser puts focus on
 * the document between the last element and the first); a return or a trap ends it, and anything else continues.
 */
const stepOf = (now, state) => reachedStep(now, state);
/** What a reached element does to the walk: a frame ends it, a return ends it, a repeat is a trap. */
function reachedStep(now, state) {
  if (now.frame) return "frame";
  if (scriptFocus(now)) return "script";
  return orderStep(now, state);
}
/** A scroller and an editable reachable by Tab report -1: only a target the tab order cannot hold is script focus. */
function scriptFocus(now) {
  if (now.tabIndex >= 0) return false;
  if (now.contentEditable === true) return false;
  return now.scroller !== true;
}
/** What an element that is not a frame or a closed root does to the walk: a return, a trap, or nothing. */
const orderStep = (now, state) => {
  if (sameElement(now.index, state.firstIndex)) return "returned";
  return sameElement(now.index, state.previousIndex) ? "trap" : "continue";
};
/** One measured element joins the walk: the first one becomes the start the return is looked for. */
function record(state, element, index) {
  state.elements.push({ ...element, index });
  if (state.first === null) state.first = element.selector;
  if (state.firstIndex === undefined) state.firstIndex = index;
  state.previous = element.selector;
  state.previousIndex = index;
  state.tabs += 1;
}
const viewportOf = (page) => page.viewportSize() ?? { width: 0, height: 0 };
/** Where a step ended: on this element, or nowhere when the keyboard left the page. */
const whereOf = (now) => (now === null ? null : now.path);
/** A walk that ended early, with the element it ended on when there is one. */
const endedAt = (state, step, where) => ({ state, step, ...(where === null ? {} : { where }) });

/** Adopt one constructed sheet into every root, so the caret is hidden without a node, an attribute or a style write. */
/**
 * Hide the caret, and verify it rather than assume it: one constructed sheet is adopted into the document and into
 * every open shadow root reachable right now (late roots included), and each root's list is remembered as it was, so
 * the finally can put it back exactly.
 */
const adoptCaretSheet = (page) =>
  page.evaluate((rule) => {
    const known = globalThis.__wtCaret;
    const sheet = known === undefined ? new globalThis.CSSStyleSheet() : known.sheet;
    sheet.replaceSync(rule);
    const roots = [document];
    const walk = (root) => {
      for (const one of root.querySelectorAll("*")) {
        if (one.shadowRoot === null) continue;
        roots.push(one.shadowRoot);
        walk(one.shadowRoot);
      }
    };
    walk(document);
    const kept = known ?? { sheet, before: new Map() };
    globalThis.__wtCaret = kept;
    const remember = (root) => {
      if (!kept.before.has(root)) kept.before.set(root, [...root.adoptedStyleSheets]);
    };
    // Re-adopted before every measurement: a root that dropped the sheet, or appeared late, still gets it.
    const ensure = (root) =>
      root.adoptedStyleSheets.includes(sheet)
        ? undefined
        : (root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet]);
    roots.forEach((root) => {
      remember(root);
      ensure(root);
    });
  }, CARET_RULE);
/** Put every root's list back exactly as it was, and fail loudly when the page moved one: the walk writes nothing. */
const removeCaretSheet = (page) =>
  page.evaluate(() => {
    const kept = globalThis.__wtCaret;
    if (kept === undefined) return true;
    const same = (keptOnes, before) =>
      keptOnes.length === before.length && keptOnes.every((one, at) => one === before[at]);
    const restored = [...kept.before].every(([root, before]) => {
      const keptOnes = root.adoptedStyleSheets.filter((one) => one !== kept.sheet);
      root.adoptedStyleSheets = before;
      return same(keptOnes, before);
    });
    delete globalThis.__wtCaret;
    return restored;
  });
/** Whether the element the walk is about to measure can show a caret, and whether that caret is still painted. */
const caretState = (page) =>
  page.evaluate(() => {
    const found = globalThis.__wt.spot();
    if (found.kind !== "element") return { kind: found.kind };
    const node = found.node;
    // Only a field that takes text shows a caret; a select, a checkbox or a range never does.
    const takesCaret = (one) => {
      const textTypes = ["text", "search", "email", "url", "tel", "password", "number"];
      return (
        one.isContentEditable === true ||
        one.tagName === "TEXTAREA" ||
        (one.tagName === "INPUT" && textTypes.includes(one.type))
      );
    };
    return {
      kind: "element",
      editable: takesCaret(node),
      caret: globalThis.getComputedStyle(node).caretColor,
    };
  });
/** Walk the tab order once, measuring each element's focus indicator, and stop on a return, a trap, or the cap. */
async function walkFocus(page, session) {
  const token = `wt-walk-${String(Date.now())}-${String(Math.random())}`;
  await page.evaluate((mark) => {
    globalThis.__wtWalk = mark;
  }, token);
  // Only a new document loses the token: a hash or a pushState in the same document carries on.
  const moved = () => page.evaluate((mark) => globalThis.__wtWalk !== mark, token);
  const viewport = viewportOf(page);
  const state = { first: null, previous: null, elements: [], tabs: 0, caretBlocked: [] };
  let walked;
  try {
    walked = await tabs(page, state, viewport, moved, session);
  } finally {
    walked = { ...(walked ?? { state, step: "failed" }), restored: await removeCaretSheet(page) };
  }
  return walked.restored === false ? { state, step: "caretLost" } : walked;
}
/** Tab through the order until it returns, traps, caps, or the page navigates under it. */
async function tabs(page, state, viewport, moved, session) {
  for (let tab = 0; tab < FOCUS_MAX_TABS; tab += 1) {
    const step = await tabStep(page, state, viewport, moved, session);
    if (step !== undefined) return step;
  }
  return { state, step: "capped" };
}
/** One Tab and the step it took, or nothing when the walk goes on; a navigation wins over the step it interrupted. */
async function tabStep(page, state, viewport, moved, session) {
  await page.keyboard.press("Tab");
  if (await moved()) return { state, step: "navigated" };
  const ended = await tabOnce(page, state, viewport, session);
  if (await moved()) return { state, step: "navigated" };
  return ended;
}
/** The body holds focus after an element: the tab order was left, not wrapped. */
const orphaned = (state) =>
  state.previous === null ? undefined : endedAt(state, "orphaned", state.previous);
/** One Tab, measured; the walk ends when the step says so, and otherwise the element is recorded. */
async function tabOnce(page, state, viewport, session) {
  const now = await focusedNow(page);
  // The document lost focus: the browser wrapped to its own chrome, and the walk goes on.
  if (now.kind === "none") return undefined;
  // The body holds focus while the document has it: an element handed focus away, so the tab order was left.
  if (now.kind === "body") return orphaned(state);
  if (await insideClosedRoot(session)) return endedAt(state, "closed", now.path);
  return settled(page, state, now, viewport);
}
/** The step a reached element takes, or the measurement when the walk continues. */
async function settled(page, state, now, viewport) {
  const step = stepOf(now, state);
  if (step !== "continue") return endedAt(state, step, whereOf(now));
  return now === null ? undefined : measured(page, state, now, viewport);
}
/** True when a caret colour is painted: `transparent` computes to zero alpha, and so does `rgba(0, 0, 0, 0)`. */
const painted = (colour) =>
  colour !== "transparent" && !/^rgba\(\s*0,\s*0,\s*0,\s*0\s*\)$/u.test(colour);
/** True when the focused element can show a caret and that caret is still painted: it cannot be read fairly. */
async function caretShows(page) {
  const seen = await caretState(page);
  return seen.kind === "element" && seen.editable === true && painted(seen.caret);
}
function blocked(state, now) {
  state.caretBlocked.push(now.path);
  if (state.firstIndex === undefined) state.firstIndex = now.index;
  state.previous = now.path;
  state.previousIndex = now.index;
  state.tabs += 1;
  return undefined;
}
/** The pixels of one element, and its place in the walk unless the blur it needs was refused. */
async function measured(page, state, now, viewport) {
  await adoptCaretSheet(page);
  if (await caretShows(page)) return blocked(state, now);
  const pixels = await focusPixels(page, clipOf(now.box, viewport));
  // A blur the element refuses leaves focus somewhere else: the measurement is not the element's, so the walk ends.
  if ((await refocusIndex(page)) !== now.index) return endedAt(state, "refocus", now.path);
  record(
    state,
    { selector: now.path, pixels, outline: now.outline, boxShadow: now.boxShadow },
    now.index,
  );
  return undefined;
}

/** The element a trap held or the frame the walk met, named on the step that ended the walk. */
const NAMED_BY = new Map([
  ["trap", "trapAt"],
  ["refocus", "refocusLost"],
  ["frame", "frame"],
  ["closed", "closedShadow"],
  ["script", "orphanedAfter"],
  ["orphaned", "orphanedAfter"],
]);
function namedBy(walked) {
  const key = NAMED_BY.get(walked.step);
  return key === undefined || walked.where === undefined ? {} : { [key]: walked.where };
}
/** A walk that threw: the block says so with its real message, so the cell is never silently passed. */
function failedWalk(error) {
  const message = error instanceof Error ? error.message : String(error);
  return {
    returned: false,
    trap: false,
    tabs: 0,
    first: null,
    elements: [],
    walkFailed: message.slice(0, 300),
  };
}
/** The walk index a trap holds, when the walk ended in one: the judge filters that element out of the findings. */
const trappedAt = (walked) => (walked.step === "trap" ? walked.state.previousIndex : undefined);
/** The error a walk threw, named for what it is: a navigation under the walk is that, whatever the browser said. */
function midWalk(error, stayed) {
  return stayed ? error : new Error("the page navigated during the walk");
}
/** The focus block a cell carries: a walk, or the reasons it could not be walked. */
async function focusFacts(page, session) {
  const startedAt = page.url();
  try {
    return await walkedFacts(page, session, startedAt);
  } finally {
    await session?.detach().catch(() => undefined);
  }
}
/** The block a walk wrote, or the failure it ended on. */
async function walkedFacts(page, session, startedAt) {
  let walked;
  try {
    walked = await walkFocus(page, session);
  } catch (error) {
    return failedWalk(midWalk(error, page.url() === startedAt));
  }
  if (walked.step === "navigated")
    return failedWalk(new Error("the page navigated during the walk"));
  if (walked.step === "caretLost")
    return failedWalk(new Error("the caret could not be hidden on the page"));
  return blockOf(walked);
}
/** The focus block a completed walk carries: its ending, its elements, and the names of what it met. */
function blockOf(walked) {
  const { state } = walked;
  const trapIndex = trappedAt(walked);
  return {
    returned: walked.step === "returned",
    trap: walked.step === "trap",
    tabs: state.tabs,
    first: state.first,
    ...(trapIndex === undefined ? {} : { trapIndex }),
    ...namedBy(walked),
    ...(state.caretBlocked.length === 0 ? {} : { caretBlocked: state.caretBlocked }),
    elements: state.elements,
  };
}

const walksFocus = (cell) =>
  cell.reducedMotion === false && (cell.theme === null || cell.theme === undefined);
/** The focus block a render's cell carries: the walk runs for the plain cell only (no reduce, no theme). */
const focusOf = async (page, cell) =>
  walksFocus(cell) ? { focus: await focusFacts(page, await sessionFor(page)) } : {};
/** A read-only CDP session for the page, when the browser offers one: it is used to see a closed shadow root. */
async function sessionFor(page) {
  try {
    return await page.context().newCDPSession(page);
  } catch {
    return undefined;
  }
}
/** The status the server answered with, or 0 when the load failed outright. */
const statusOf = (response) => (response === null ? 0 : response.status());

/** One render of one cell: a fresh context, the window and media state, the theme, and the settle rule. */
async function renderOnce(browser, cell, exempt) {
  const started = Date.now();
  const context = await browser.newContext({
    viewport: { width: cell.width, height: cell.height },
    reducedMotion: cell.reducedMotion ? "reduce" : "no-preference",
    ...colorScheme(cell.theme),
  });
  try {
    await applyTheme(context, cell.theme);
    await context.addInitScript(FOCUS_HELPERS);
    const page = await context.newPage();
    const response = await page.goto(cell.url, { waitUntil: "load", timeout: SETTLE.timeoutMs });
    const outcome = await settleTo(page, started);
    const facts = {
      settled: outcome.settled,
      elapsedMs: Date.now() - started,
      inFlight: outcome.inFlight,
      ...outcome.sample,
      // This branch's focus walk and main's overflow recording are facts of the same render.
      overflow: await overflowOf(page, exempt),
    };
    return { status: statusOf(response), facts, ...(await focusOf(page, cell)) };
  } catch (error) {
    return {
      status: 0,
      facts: {
        settled: false,
        elapsedMs: Date.now() - started,
        error: String(error).slice(0, 300),
      },
    };
  } finally {
    await context.close();
  }
}

const agreedFacts = (facts) =>
  facts.length === 2 && facts.every((one) => one.settled) && sameLayout(facts[0], facts[1]);

/** Which of the two renders' shared facts differ, named for the finding. */
function signatureDiffs([first, second]) {
  return SHARED.flatMap(([key, label]) =>
    first[key] === second[key] ? [] : [`${label} ${String(first[key])} vs ${String(second[key])}`],
  );
}

/** Why two renders of one cell disagree: which did not settle, or what differs between them. */
function disagreement(facts) {
  const unsettled = facts.filter((one) => !one.settled).length;
  if (unsettled > 0) {
    return `${String(unsettled)} of ${String(facts.length)} renders did not settle within ${String(SETTLE.timeoutMs)} ms`;
  }
  const diffs = signatureDiffs(facts);
  return `its two renders disagree (${diffs.length === 0 ? "fonts or network differed" : diffs.join(", ")})`;
}

/** One cell: two renders, whether they agree, and the full facts either way. */
async function renderCell(browser, cell, origin) {
  const first = await renderOnce(browser, cell, request.exempt);
  const second = await renderOnce(browser, cell, request.exempt);
  const facts = [first.facts, second.facts];
  const agreed = agreedFacts(facts);
  const row = {
    route: cell.url.slice(origin.length),
    width: cell.width,
    height: cell.height,
    reducedMotion: cell.reducedMotion,
    theme: cell.theme === null ? null : cell.theme.scheme,
    status: first.status,
    agreed,
    renders: facts,
    // The walk is a fact about the cell, not about one render: it is written once, beside the renders.
    ...(first.focus === undefined ? {} : { focus: first.focus }),
  };
  return agreed ? row : { ...row, reason: disagreement(facts) };
}

async function renderAll() {
  const origin = new URL(request.cells[0]?.url ?? "http://127.0.0.1/").origin;
  const browser = await chromium.launch();
  try {
    const cells = [];
    for (const cell of request.cells) {
      cells.push(await renderCell(browser, cell, origin));
    }
    return { cells, origin };
  } finally {
    await browser.close();
  }
}

try {
  const { cells, origin } = await renderAll();
  mkdirSync(dirname(request.report), { recursive: true });
  writeFileSync(
    request.report,
    `${JSON.stringify({ version: 1, origin, settle: SETTLE, exempt: request.exempt, cells }, null, 2)}\n`,
  );
  process.stdout.write(
    JSON.stringify({
      cells: cells.map((cell) => ({
        status: cell.status,
        agreed: cell.agreed,
        ...(cell.reason === undefined ? {} : { reason: cell.reason }),
      })),
    }),
  );
} catch (error) {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exit(1);
}
