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
import {
  ACTIVITY_RECORDER,
  MOTION_STEPS,
  READ_ACTIVITY,
  WATCH_SHEETS,
  trailingActivity,
} from "./activity.mjs";

const request = JSON.parse(readFileSync(process.argv[2], "utf8"));
const load = createRequire(join(request.cwd, "package.json"));
const { chromium } = load(request.tools.playwright);

/** Optional args for parity runs (e.g. SwiftShader or Metal); empty launches default Chromium. */
const chromiumLaunchOptions = () => {
  const raw = process.env.WEBTOPS_CHROMIUM_ARGS;
  if (raw === undefined || raw.trim() === "") return {};
  return { args: raw.trim().split(/\s+/u) };
};

const SETTLE = request.settle;
/** Pixels a keyboard-reachable element's region is padded by, so a ring drawn outside its box is compared too. */
const FOCUS_PAD = 4;
/** Elements that take focus but hold content the walk does not enter (WEB_TOPS.md section 7). */
export const FOCUS_FRAME_TAGS = ["iframe", "frame", "object", "embed"].map((one) =>
  one.toUpperCase(),
);
/** A walk that has not come back to its start after this many Tabs is a trap, not a pass (W-45). */
const FOCUS_MAX_TABS = 200;
/** The window W-43 watches: with reduce emulated and no input, nothing may visibly change across it. */
const MOTION_WINDOW_MS = 2000;
/** Eleven samples across the window, at the uneven steps of `MOTION_STEPS`. */
const MOTION_SAMPLES = 11;
/** Canvas and video elements beyond this count are not watched; a cell with more is a page to split. */
const MOTION_MAX_MEDIA = 8;
/** An init script that counts requestAnimationFrame callbacks, so a loop that paints is seen (W-43). */
/** Record the context type each canvas asks for, and never change the answer. Read only, by construction. */
/** A blank PNG of a canvas's own size, as a data URL: a 2d canvas equal to it never painted. */
const BLANK_CANVAS = () => {
  const blankOf = (node) => {
    const blank = document.createElement("canvas");
    blank.width = node.width;
    blank.height = node.height;
    return blank.toDataURL();
  };
  globalThis.__webtopsTwoDimensional = (node) => {
    if (globalThis.__webtopsBackend?.get(node) !== "2d") return null;
    try {
      return node.toDataURL() !== blankOf(node);
    } catch {
      return null;
    }
  };
  globalThis.__webtopsPixels = (node) => {
    try {
      return node.toDataURL();
    } catch {
      return null;
    }
  };
  globalThis.__webtopsDrawCount = (node) => globalThis.__webtopsDrawMap?.get(node) ?? null;
  globalThis.__webtopsAdapterOf = (node) => globalThis.__webtopsAdapters?.get(node) ?? null;
  const callIf = (helper, node) => (typeof helper === "function" ? helper(node) : null);
  globalThis.__webtopsVideoState = (node) => ({
    kind: "video",
    painted: true,
    moved: !node.paused && !node.ended,
    clock: node.currentTime,
  });
  globalThis.__webtopsCanvasState = (node) => {
    const pixels = callIf(globalThis.__webtopsPixels, node);
    const draws = callIf(globalThis.__webtopsDrawCount, node);
    const shown = callIf(globalThis.__webtopsTwoDimensional, node);
    return {
      kind: "canvas",
      painted: shown === null ? draws !== null && draws > 0 : shown,
      draws,
      pixels,
    };
  };
};
const CONTEXT_RECORDER = () => {
  const canvas = globalThis.HTMLCanvasElement.prototype;
  const original = canvas.getContext;
  const seen = new WeakMap();
  const draws = new WeakMap();
  const adapters = new WeakMap();
  globalThis.__webtopsBackend = seen;
  globalThis.__webtopsDrawMap = draws;
  globalThis.__webtopsAdapters = adapters;
  const backendName = (type) => (type === "webgl2" ? "webgl" : type);
  const DRAW_CALLS = [
    "drawArrays",
    "drawElements",
    "drawArraysInstanced",
    "drawElementsInstanced",
    "drawRangeElements",
    "multiDrawArraysWEBGL",
    "multiDrawElementsWEBGL",
  ];
  const wrapDraw = (context, name, node) => {
    const call = Reflect.get(context, name);
    if (typeof call !== "function") return;
    Object.defineProperty(context, name, {
      value: function counted(...args) {
        draws.set(node, (draws.get(node) ?? 0) + 1);
        return call.apply(this, args);
      },
      writable: true,
      configurable: true,
    });
  };
  const unmasked = (context, info, name, fallback) =>
    (info === null ? null : context.getParameter(Reflect.get(info, name))) ??
    context.getParameter(fallback) ??
    null;
  const recordWebgl = (context, node) => {
    draws.set(node, 0);
    for (const name of DRAW_CALLS) wrapDraw(context, name, node);
    const info = context.getExtension("WEBGL_debug_renderer_info");
    adapters.set(node, {
      vendor: unmasked(context, info, "UNMASKED_VENDOR_WEBGL", context.VENDOR),
      renderer: unmasked(context, info, "UNMASKED_RENDERER_WEBGL", context.RENDERER),
    });
  };
  const noteContext = (type, context, node) => {
    if (seen.get(node) === undefined) seen.set(node, backendName(type));
    if (type === "webgl" || type === "webgl2") recordWebgl(context, node);
  };
  const recorded = function recording(type, ...rest) {
    const context = original.call(this, type, ...rest);
    if (context !== null) noteContext(type, context, this);
    return context;
  };
  canvas.getContext = recorded;
};
const RAF_COUNTER = () => {
  const raf = globalThis.requestAnimationFrame.bind(globalThis);
  globalThis.__webtopsRaf = 0;
  globalThis.requestAnimationFrame = (callback) => {
    globalThis.__webtopsRaf += 1;
    return raf(callback);
  };
};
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

const sameLayout = (left, right) =>
  SHARED.every(([key]) => Reflect.get(left, key) === Reflect.get(right, key));
/** How many samples in a row the layout has held: 0 when it moved, else one more than before. */
const nextStable = (previous, sample, stable) =>
  previous !== null && sameLayout(previous, sample) ? stable + 1 : 0;
const quiet = (state) => state.inFlight === 0 && Date.now() - state.last >= SETTLE.quietMs;
const ready = (sample, stable, state) =>
  sample.fonts === "loaded" && quiet(state) && stable >= SETTLE.stableSamples;

/** Samples the page until it settles, or reports what was there when the time ran out. */

/** After the page settles, put the matrix theme back when a SPA overwrote it from storage. */
async function ensureThemeOnPage(page, theme) {
  if (theme === null || theme.mechanism === "media") return;
  const changed = await page.evaluate(
    ({ mechanism, name, scheme }) => {
      const root = document.documentElement;
      const wanted =
        mechanism === "attribute"
          ? root.getAttribute(name) === scheme
          : root.classList.contains(`${name}-${scheme}`);
      if (wanted) return false;
      if (mechanism === "attribute") root.setAttribute(name, scheme);
      else root.classList.add(`${name}-${scheme}`);
      return true;
    },
    { mechanism: theme.mechanism, name: theme.name, scheme: theme.scheme },
  );
  if (changed)
    await page.evaluate(
      () => new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve())),
    );
}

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
  /**
   * Every shadow root the page attaches, closed or open, by its host. The native call stays in this closure, and the
   * page's `host.shadowRoot` stays null for a closed root: the map is the only way in.
   */
  const kept = new WeakMap();
  const attached = new Set();
  const attach = globalThis.Element.prototype.attachShadow;
  globalThis.Element.prototype.attachShadow = function keptAttached(init) {
    const root = attach.call(this, init);
    kept.set(this, root);
    attached.add(root);
    return root;
  };
  /** A node's root: the one kept from attachShadow, else the one the page can still see. */
  const shadowOf = (node) => kept.get(node) ?? node.shadowRoot;
  const absent = (node) => node === null || node === undefined;
  /** A host's focused node inside its root, from inside a closed one too. */
  const nested = (node) => (absent(node) ? null : (shadowOf(node)?.activeElement ?? null));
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
  globalThis.__wt = {
    deepest,
    name,
    index,
    isFrame,
    spot,
    held: null,
    roots: () => [...attached],
  };
};
/** Whether one CDP execution context is the marked frame: the probe is set in the frame itself through Playwright. */
async function markedContext(session, id) {
  try {
    const answer = await session.send("Runtime.evaluate", {
      expression: "globalThis.__wtFocusProbe === true",
      contextId: id,
      returnByValue: true,
    });
    return answer.result.value === true;
  } catch {
    return false;
  }
}
/** The main-world execution context of one same-origin frame, found by a marker Playwright sets in that frame. *… */
async function frameContext(session, frame) {
  await frame.evaluate(() => {
    globalThis.__wtFocusProbe = true;
  });
  const contexts = [];
  session.on("Runtime.executionContextCreated", (event) => {
    const aux = event.context.auxData;
    if (aux !== undefined && aux.isDefault === true) contexts.push(event.context.id);
  });
  await session.send("Runtime.enable");
  await sleep(0);
  let found;
  for (const id of contexts) {
    if (await markedContext(session, id)) {
      found = id;
      break;
    }
  }
  await frame.evaluate(() => {
    delete globalThis.__wtFocusProbe;
  });
  return found;
}
/** The describe answer for the deepest focused node in one context: whether it carries a closed shadow root. */
async function closedIn(session, contextId) {
  const found = await session.send("Runtime.evaluate", {
    expression: "globalThis.__wt.deepest(document.activeElement)",
    returnByValue: false,
    ...(contextId === undefined ? {} : { contextId }),
  });
  const objectId = found.result.objectId;
  if (objectId === undefined) return false;
  const described = await session.send("DOM.describeNode", { objectId, pierce: true, depth: 1 });
  return (described.node.shadowRoots ?? []).some((root) => root.shadowRootType === "closed");
}
/** The closed-root answer for the page's own world, or for a same-origin frame's world found by a marker. */
async function closedAt(session, page, frame) {
  if (frame === page.mainFrame()) return closedIn(session, undefined);
  const contextId = await frameContext(session, frame);
  return contextId === undefined ? false : closedIn(session, contextId);
}
/**
 * Whether the focused element carries a declarative closed shadow root, read with a read-only CDP call in the context
 * focus is in: the page, or any same-origin frame (which shares the page's CDP target, so its main world is found by
 * a marker). `__wt.deepest` descends the roots the page attached through the kept map; a
 * `<template shadowrootmode="closed">` root bypasses `attachShadow`, so the deepest element is the host and its closed
 * root is what the browser describes. The DOM is described, never changed, and focus is untouched.
 */
async function insideClosedRoot(page, frame) {
  let session;
  try {
    session = await page.context().newCDPSession(page);
  } catch {
    return false;
  }
  try {
    return await closedAt(session, page, frame);
  } finally {
    await session.detach().catch(() => undefined);
  }
}
/** The element focus is on, with the frame path before it and the offset of that frame's viewport in the page. */
const focusedNow = (context, prefix, offset) =>
  context.evaluate(
    ({ tags, before, dx, dy }) => {
      const found = globalThis.__wt.spot();
      if (found.kind !== "element") return { kind: found.kind };
      const node = found.node;
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      // Chromium focuses a scroll box at tabIndex -1: an overflow that lets it scroll, with something to scroll.
      const scrollable = () => {
        const moves = (overflow, room) =>
          (overflow === "auto" || overflow === "scroll") && room > 0;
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
        prefix: before,
        path: `${before}${globalThis.__wt.name(node)}`,
        // A clone can carry the same name: the frame's own node index is what tells two elements apart.
        identity: `${before}${String(globalThis.__wt.index(node))}`,
        frame: tags.includes(node.tagName),
        box: { x: rect.x + dx, y: rect.y + dy, width: rect.width, height: rect.height },
        outline: `${style.outlineStyle} ${style.outlineWidth}`,
        boxShadow: style.boxShadow,
      };
    },
    { tags: FOCUS_FRAME_TAGS, before: prefix, dx: offset.x, dy: offset.y },
  );
/** One frame element's place in its own context: its name, whether it is a frame, and where its content viewport starts. */
const frameProbe = (context, tags) =>
  context.evaluate((known) => {
    const node = globalThis.__wt.deepest(document.activeElement);
    const name = node === null ? null : globalThis.__wt.name(node);
    if (node === null || node === document.body) return { name, frame: false };
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    const px = (value) => Number.parseFloat(value) || 0;
    return {
      name,
      frame: known.includes(node.tagName),
      // A cross-origin frame's contentDocument is null to this document, whatever the tool can reach through CDP.
      reachable: node.contentDocument !== null,
      origin: {
        x: rect.x + node.clientLeft + px(style.paddingLeft),
        y: rect.y + node.clientTop + px(style.paddingTop),
      },
    };
  }, tags);
/** The frame a frame element holds, or null when it holds none the page can reach (another origin). */
async function childFrameOf(context) {
  const handle = await context.evaluateHandle(() =>
    globalThis.__wt.deepest(document.activeElement),
  );
  const element = handle.asElement();
  return element === null ? null : element.contentFrame();
}
/**
 * Where focus sits, descending every same-origin frame on the way: the context it is in, the name prefix the frame
 * chain gives it, and that context's viewport offset in the page. A frame it cannot read is named instead.
 */
async function walkTarget(page) {
  let frame = page.mainFrame();
  let prefix = "";
  const offset = { x: 0, y: 0 };
  for (;;) {
    const probe = await frameProbe(frame, FOCUS_FRAME_TAGS);
    const next = await nextFrame(frame, probe, prefix);
    if (next === undefined) return { frame, prefix, offset };
    if (next.blocked !== undefined) return { frame, prefix, offset, blocked: next.blocked };
    prefix = `${prefix}${next.name} >> `;
    offset.x += next.origin.x;
    offset.y += next.origin.y;
    frame = next.frame;
  }
}
/** The same-origin frame this frame element holds, its name, and its origin; or the frame that cannot be read. */
async function nextFrame(frame, probe, prefix) {
  if (probe.frame !== true) return undefined;
  const blocked = `${prefix}${String(probe.name)}`;
  if (probe.reachable !== true) return { blocked };
  const child = await childFrameOf(frame);
  if (child === null) return { blocked };
  return { frame: child, name: String(probe.name), origin: probe.origin };
}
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
const blurHeld = (context) =>
  context.evaluate(() => {
    const node = globalThis.__wt.deepest(document.activeElement);
    if (node === null) return false;
    globalThis.__wt.held = node;
    node.blur();
    return true;
  });
/** Put focus back where the walk had it, so the next Tab continues from the same place in the tab order. */
const refocusHeld = (context) =>
  context.evaluate(() => {
    const held = globalThis.__wt.held;
    if (typeof held?.focus !== "function") return false;
    held.focus();
    return true;
  });
/** Where focus sits after the blur and refocus, by name: the walk refuses when it is not the element it measured. */
const focusedPath = (context) =>
  context.evaluate(() => {
    const node = globalThis.__wt.deepest(document.activeElement);
    return node === null || node === document.body ? null : globalThis.__wt.name(node);
  });
/** How many pixels of the element's region change when it takes focus: the indicator, measured, never inferred. */
async function focusPixels(page, context, clip) {
  const focused = await shotOf(page, clip);
  if (!(await blurHeld(context))) return 0;
  const blurred = await shotOf(page, clip);
  await refocusHeld(context);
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
  if (sameElement(now.identity, state.firstKey)) return "returned";
  return sameElement(now.identity, state.previousKey) ? "trap" : "continue";
};
/** One measured element joins the walk: the first one becomes the start the return is looked for. */
function record(state, element, identity) {
  // One serial for the whole walk, across every frame: the judge filters a trap's element by this number.
  state.next += 1;
  state.elements.push({ ...element, index: state.next });
  if (state.first === null) state.first = element.selector;
  state.firstKey ??= identity;
  state.previous = element.selector;
  state.previousKey = identity;
  state.previousIndex = state.next;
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
const adoptCaretSheet = (context) =>
  context.evaluate((rule) => {
    // The caret as the page has it before the sheet hides it. A page that later hides a visible caret with a
    // caret-color transition starts none under the sheet, so the read here is what the page would have shown.
    globalThis.__webtopsActivity?.caret();
    /**
     * Every root the sheet goes into: the document, the roots the recorder watched (reduced cells), the roots the focus
     * helpers kept (every cell, closed ones included), and any open root nested inside any of them.
     */
    const recorderRoots = () => {
      const state = globalThis.__webtopsActivity;
      return state === undefined ? [] : [...state.roots];
    };
    const helperRoots = () => globalThis.__wt?.roots?.() ?? [];
    const knownRoots = () => [document, ...recorderRoots(), ...helperRoots()];
    const rootsNow = () => {
      const known = knownRoots();
      const open = [];
      const take = (one) => {
        if (one === null || open.includes(one)) return;
        open.push(one);
      };
      const walk = (root) => {
        for (const one of root.querySelectorAll("*")) {
          take(one.shadowRoot);
          if (one.shadowRoot !== null) walk(one.shadowRoot);
        }
      };
      for (const root of new Set(known)) walk(root);
      return [...new Set([...known, ...open])];
    };
    const keeper = () => {
      const known = globalThis.__wtCaret;
      if (known !== undefined) return known;
      return { sheet: new globalThis.CSSStyleSheet(), before: new Map() };
    };
    const kept = keeper();
    const sheet = kept.sheet;
    sheet.replaceSync(rule);
    const roots = rootsNow();
    globalThis.__wtCaret = kept;
    const remember = (root) => {
      if (!kept.before.has(root)) kept.before.set(root, [...root.adoptedStyleSheets]);
    };
    // Re-adopted before every measurement: a root that dropped the sheet, or appeared late, still gets it.
    const ensure = (root) =>
      root.adoptedStyleSheets.includes(sheet)
        ? undefined
        : (root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet]);
    const caretTransitions = () =>
      roots.flatMap((root) =>
        root.getAnimations().filter((one) => one.transitionProperty === "caret-color"),
      );
    const existing = new Set(caretTransitions());
    const unstart = () => {
      for (const one of caretTransitions()) {
        if (!existing.has(one)) one.cancel();
      }
    };
    roots.forEach((root) => {
      remember(root);
      ensure(root);
    });
    // The sheet changes every caret colour at once, which a caret-color transition would show fading over the window:
    // style is flushed now, and any transition the switching started (none that was running before it) is cancelled
    // before a frame can show it. The page's own transitions are never touched.
    globalThis.getComputedStyle(document.documentElement).getPropertyValue("caret-color");
    unstart();
  }, CARET_RULE);
/** Put every root's list back exactly as it was, and fail loudly when the page moved one: the walk writes nothing. */
const removeCaretSheet = (context) =>
  context.evaluate(() => {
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
const caretState = (context) =>
  context.evaluate(() => {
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
async function walkFocus(page) {
  const token = `wt-walk-${String(Date.now())}-${String(Math.random())}`;
  await page.evaluate((mark) => {
    globalThis.__wtWalk = mark;
  }, token);
  // Only a new document loses the token: a hash or a pushState in the same document carries on.
  const moved = () => page.evaluate((mark) => globalThis.__wtWalk !== mark, token);
  const viewport = viewportOf(page);
  const state = {
    first: null,
    previous: null,
    firstKey: undefined,
    previousKey: undefined,
    elements: [],
    tabs: 0,
    next: 0,
    caretBlocked: [],
  };
  let walked;
  try {
    walked = await tabs(page, state, viewport, moved);
  } finally {
    walked = { ...(walked ?? { state, step: "failed" }), restored: await restoreSheets(page) };
  }
  return walked.restored === false ? { state, step: "caretLost" } : walked;
}
/** Put every frame's adopted lists back: the walk may have measured inside more than one document. */
async function restoreSheets(page) {
  let restored = true;
  for (const frame of page.frames()) {
    restored = (await removeCaretSheet(frame)) && restored;
  }
  return restored;
}
async function tabs(page, state, viewport, moved) {
  for (let tab = 0; tab < FOCUS_MAX_TABS; tab += 1) {
    const step = await tabStep(page, state, viewport, moved);
    if (step !== undefined) return step;
  }
  return { state, step: "capped" };
}
/** One Tab and the step it took, or nothing when the walk goes on; a navigation wins over the step it interrupted. */
async function tabStep(page, state, viewport, moved) {
  await page.keyboard.press("Tab");
  if (await moved()) return { state, step: "navigated" };
  const ended = await tabOnce(page, state, viewport);
  if (await moved()) return { state, step: "navigated" };
  return ended;
}
/** The body holds focus after an element: the tab order was left, not wrapped. */
const orphaned = (state) =>
  state.previous === null ? undefined : endedAt(state, "orphaned", state.previous);
/** One Tab, measured; the walk ends when the step says so, and otherwise the element is recorded. */
async function tabOnce(page, state, viewport) {
  const target = await walkTarget(page);
  if (target.blocked !== undefined) return endedAt(state, "frame", target.blocked);
  const now = await focusedNow(target.frame, target.prefix, target.offset);
  if (now.kind !== "element") return nonElement(target, now, page, state);
  const closed = await closedHere(target, page);
  return closed
    ? endedAt(state, "closed", now.path)
    : settled(page, target.frame, state, now, viewport);
}
/** Not an element: the main body ends the order, and a frame's body or a lost focus goes on. */
function nonElement(target, now, page, state) {
  if (now.kind === "none") return undefined;
  if (target.frame !== page.mainFrame()) return undefined;
  return orphaned(state);
}
/** Whether a declarative closed root stops this step: asked in the context focus is in, frame or page. */
const closedHere = (target, page) => insideClosedRoot(page, target.frame);
/** The step a reached element takes, or the measurement when the walk continues. */
async function settled(page, frame, state, now, viewport) {
  const step = stepOf(now, state);
  if (step !== "continue") return endedAt(state, step, whereOf(now));
  return now === null ? undefined : measured(page, frame, state, now, viewport);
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
  if (state.first === null) state.first = now.path;
  state.firstKey ??= now.identity;
  state.previous = now.path;
  state.previousKey = now.identity;
  state.previousIndex = undefined;
  state.tabs += 1;
  return undefined;
}
/** The pixels of one element, and its place in the walk unless the blur it needs was refused. */
async function measured(page, frame, state, now, viewport) {
  await adoptCaretSheet(frame);
  if (await caretShows(frame)) return blocked(state, now);
  const pixels = await focusPixels(page, frame, clipOf(now.box, viewport));
  // A blur the element refuses leaves focus somewhere else: the measurement is not the element's, so the walk ends.
  if (`${now.prefix}${String(await focusedPath(frame))}` !== now.path) {
    return endedAt(state, "refocus", now.path);
  }
  record(
    state,
    {
      selector: now.path,
      pixels,
      outline: now.outline,
      boxShadow: now.boxShadow,
    },
    now.identity,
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
async function focusFacts(page) {
  const startedAt = page.url();
  return await walkedFacts(page, startedAt);
}
/** The block a walk wrote, or the failure it ended on. */
async function walkedFacts(page, startedAt) {
  let walked;
  try {
    walked = await walkFocus(page);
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
const focusOf = async (page, cell) => (walksFocus(cell) ? { focus: await focusFacts(page) } : {});
const statusOf = (response) => (response === null ? 0 : response.status());

/** One render of one cell: a fresh context, the window and media state, the theme, and the settle rule. */
/** The animations still running, each with the element it runs on and any acknowledgement it carries. */
const animationsOf = (page, motionAllow) =>
  page.evaluate((allow) => {
    const idOf = (element) => (element.id ? `#${element.id}` : "");
    const classesOf = (element) =>
      element.classList.length > 0 ? `.${[...element.classList].slice(0, 2).join(".")}` : "";
    const nameOf = (element) =>
      `${element.tagName.toLowerCase()}${idOf(element)}${classesOf(element)}`;
    const label = (element) => (element == null ? "the document" : nameOf(element));
    const entryOf = (element) =>
      element == null || typeof element.matches !== "function"
        ? undefined
        : allow.find((one) => element.closest(one.selector) !== null);
    const allowed = (element) => {
      const entry = entryOf(element);
      if (entry === undefined) return null;
      return { source: "layers.rendered.motion_allow", reason: entry.reason };
    };
    const animateName = (animation) =>
      String(
        animation.animationName ?? animation.transitionProperty ?? animation.id ?? "animation",
      );
    return document
      .getAnimations()
      .filter((animation) => animation.playState === "running")
      .slice(0, 8)
      .map((animation) => ({
        name: animateName(animation),
        target: label(animation.effect?.target),
        allow: allowed(animation.effect?.target),
      }));
  }, motionAllow);
/** Every canvas and video on the page by name, so one past the cap is named rather than silently dropped. */
const mediaOpportunities = (page, motionAllow) =>
  page.evaluate((allow) => {
    const nameOf = (element) =>
      `${element.tagName.toLowerCase()}${element.id === "" ? "" : `#${element.id}`}`;
    const entryOf = (element) => allow.find((one) => element.closest(one.selector) !== null);
    const allowOf = (element) => {
      const entry = entryOf(element);
      return entry === undefined
        ? null
        : { source: "layers.rendered.motion_allow", reason: entry.reason };
    };
    const backendOf = (element) =>
      element.tagName === "CANVAS" ? (globalThis.__webtopsBackend?.get(element) ?? null) : null;
    return [...document.querySelectorAll("canvas, video")].map((element) => ({
      selector: nameOf(element),
      kind: element.tagName.toLowerCase(),
      backend: backendOf(element),
      allow: allowOf(element),
    }));
  }, motionAllow);
/** The canvas and video elements on the page, each with its backend, its acknowledgement and its box. */
const mediaElements = (page, motionAllow) =>
  page.evaluate(
    ([limit, allow]) => {
      const idOf = (element) => (element.id ? `#${element.id}` : "");
      const classesOf = (element) =>
        element.classList.length > 0 ? `.${[...element.classList].slice(0, 2).join(".")}` : "";
      const nameOf = (element) =>
        `${element.tagName.toLowerCase()}${idOf(element)}${classesOf(element)}`;
      const entryOf = (element) => allow.find((one) => element.closest(one.selector) !== null);
      const allowed = (element) => {
        const entry = entryOf(element);
        if (entry === undefined) return null;
        return { source: "layers.rendered.motion_allow", reason: entry.reason };
      };
      const backendOf = (element) => {
        if (element.tagName !== "CANVAS") return null;
        const recorded = globalThis.__webtopsBackend?.get(element);
        return recorded ?? null;
      };
      return [...document.querySelectorAll("canvas, video")]
        .slice(0, limit)
        .map((element, index) => {
          const box = element.getBoundingClientRect();
          const content = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          const inset = (side) =>
            Number.parseFloat(Reflect.get(style, `border${side}Width`)) +
            Number.parseFloat(Reflect.get(style, `padding${side}`));
          const leftEdge = content.x + inset("Left");
          const topEdge = content.y + inset("Top");
          return {
            contentBox: {
              x: leftEdge,
              y: topEdge,
              width: Math.max(0, content.right - inset("Right") - leftEdge),
              height: Math.max(0, content.bottom - inset("Bottom") - topEdge),
            },
            index,
            selector: nameOf(element),
            kind: element.tagName.toLowerCase(),
            backend: backendOf(element),
            allow: allowed(element),
            box: { x: box.x, y: box.y, width: box.width, height: box.height },
          };
        });
    },
    [MOTION_MAX_MEDIA, motionAllow],
  );
/** True when the element at `at` is a canvas, which is the only backend that can hold a webgpu context. */
const isCanvasAt = (page, index) =>
  page.evaluate(
    (at) => [...document.querySelectorAll("canvas, video")][at]?.tagName === "CANVAS",
    index,
  );
/** The adapter a webgpu canvas got, or null: the finding records it, and no adapter is not evaluated. */
const adapterOf = async (page, index) => {
  if (!(await isCanvasAt(page, index))) return null;
  return page.evaluate(async () => {
    const gpu = globalThis.navigator.gpu;
    if (gpu === undefined) return null;
    const adapter = await gpu.requestAdapter();
    if (adapter === null) return null;
    const info = adapter.info;
    if (info === undefined) return {};
    return { vendor: info.vendor, architecture: info.architecture, description: info.description };
  });
};
const sameSize = (before, after) => before.width === after.width && before.height === after.height;
const differsAt = (a, b, index) =>
  a[index] !== b[index] || a[index + 1] !== b[index + 1] || a[index + 2] !== b[index + 2];
/** How many RGBA values differ between two frames of the same size; 0 is a still region. */
function changedPixels(before, after) {
  if (!sameSize(before, after)) return Number.MAX_SAFE_INTEGER;
  let changed = 0;
  const a = before.data;
  const b = after.data;
  for (let index = 0; index < a.length; index += 4) changed += differsAt(a, b, index) ? 1 : 0;
  return changed;
}
/** The RGBA word at a byte index, as a number: a crop is a plain array, so no Buffer method is assumed. */
const colourAt = (data, index) =>
  ((data[index] << 24) | (data[index + 1] << 16) | (data[index + 2] << 8) | data[index + 3]) >>> 0;
/** Distinct colours, capped: one colour is a clear frame, and a clear frame was never painted. */
function paintedFrame(frame) {
  const colours = new Set();
  for (let index = 0; index < frame.data.length; index += 4) {
    colours.add(colourAt(frame.data, index));
    if (colours.size > 1) return true;
  }
  return false;
}
/** A 2d canvas is painted when its pixels differ from a blank canvas of its size; null asks for the screenshot. */
const paintedByPixels = (page, index) =>
  page.evaluate((at) => {
    const node = [...document.querySelectorAll("canvas, video")][at];
    if (node === undefined || node.tagName !== "CANVAS") return null;
    return globalThis.__webtopsTwoDimensional(node);
  }, index);
/** One watched element: read where the viewport shows it, by its own kind where it does not. */
async function mediaFact(page, element, samples, { states, opening }) {
  const crop = viewportClip(element.contentBox ?? element.box, samples.at(0));
  if (crop === undefined) return offscreenFact(page, element, states);
  const crops = samples.map((frame) => cropOf(frame, crop));
  const backend = await backendNow(page, element);
  return {
    selector: element.selector,
    kind: element.kind,
    backend,
    adapter: await adapterNow(page, element, backend),
    allow: element.allow,
    painted: await paintedOf(page, element, crops),
    changed: judgedChange(
      stepsOf(crops, (before, after) => changedPixels(before, after) > 0),
      ownRises(opening, states, element.index),
      crops.length,
    ),
  };
}
/** The part of a box the viewport shows, or undefined when the element is entirely off screen. */
function viewportClip(box, frame) {
  if (frame === undefined) return undefined;
  const left = Math.max(0, Math.ceil(box.x));
  const top = Math.max(0, Math.ceil(box.y));
  const right = Math.min(frame.width, Math.floor(box.x + box.width));
  const bottom = Math.min(frame.height, Math.floor(box.y + box.height));
  return right - left < 1 || bottom - top < 1
    ? undefined
    : { x: left, y: top, width: right - left, height: bottom - top };
}
/** A viewport frame cropped to a clip, so media is compared without another screenshot. */
function cropOf(frame, clip) {
  const data = new Uint8Array(clip.width * clip.height * 4);
  for (let row = 0; row < clip.height; row += 1) {
    const from = ((clip.y + row) * frame.width + clip.x) * 4;
    data.set(frame.data.subarray(from, from + clip.width * 4), row * clip.width * 4);
  }
  return { width: clip.width, height: clip.height, data };
}
/** The backend at the end of the window, so a canvas created late is not read as none. */
const backendNow = (page, element) =>
  page.evaluate((at) => {
    const node = [...document.querySelectorAll("canvas, video")][at];
    return node === undefined ? null : (globalThis.__webtopsBackend?.get(node) ?? null);
  }, element.index);
/** The adapter at the end of the window: the page's own context for webgl, the adapter request for webgpu. */
async function adapterNow(page, element, backend) {
  if (backend === "webgpu") return adapterOf(page, element.index);
  if (backend !== "webgl") return null;
  const own = await page.evaluate((at) => {
    const node = [...document.querySelectorAll("canvas, video")][at];
    return node === undefined ? null : (globalThis.__webtopsAdapterOf?.(node) ?? null);
  }, element.index);
  return own === null
    ? null
    : { vendor: own.vendor, architecture: own.renderer, description: null };
}
/** Painted: a 2d canvas by its pixels, any other by the content frame holding more than one colour. */
async function paintedOf(page, element, frames) {
  if (element.kind === "video") return true;
  const pixels = await paintedByPixels(page, element.index);
  if (pixels !== null) return pixels;
  return drawnAndColoured(frames, await drawCountOf(page, element));
}
/** A frame counts as painted when it holds more than one colour, and a webgl canvas only after it drew. */
const drawnAndColoured = (frames, draws) => {
  const coloured = frames.some((frame) => paintedFrame(frame));
  return draws === null ? coloured : draws > 0 && coloured;
};
/** How many draw calls the page's own context made on this element, or null when it is not a webgl canvas. */
const drawCountOf = (page, element) =>
  page.evaluate((at) => {
    const node = [...document.querySelectorAll("canvas, video")][at];
    return node === undefined ? null : (globalThis.__webtopsDrawCount?.(node) ?? null);
  }, element.index);
/** An element the viewport never shows: read by its own kind across the window, never cropped. */
async function offscreenFact(page, element, states) {
  const backend = await backendNow(page, element);
  const adapter = await adapterNow(page, element, backend);
  const series = states.map((one) => one[element.index]).filter((one) => one !== undefined);
  return offscreenByKind(element, backend, adapter, series);
}
/** A video passes unless it plays or its clock steps; a canvas is read by its pixels or its draw count. */
function offscreenByKind(element, backend, adapter, series) {
  const base = {
    selector: element.selector,
    kind: element.kind,
    backend,
    adapter,
    allow: element.allow,
    offscreen: true,
  };
  const last = series.at(-1);
  if (last === undefined) return { ...base, painted: false, changed: false };
  if (last.kind === "video") return { ...base, painted: true, changed: videoRan(series) };
  return { ...base, ...canvasRan(series, backend) };
}
/** A video ran when it played at any sample, or its clock stepped. */
const videoRan = (series) =>
  series.some((one, at) => one.moved === true || (at > 0 && one.clock !== series[at - 1].clock));
/** A 2d canvas ran when its pixels stepped; any other canvas ran when it drew more. */
function canvasRan(series, backend) {
  if (backend !== "2d") {
    const draws = series.map((one) => one.draws ?? 0);
    const drew = stepsOf(draws, (before, after) => after > before);
    return { painted: draws.at(-1) > 0, changed: movesAgain(drew) };
  }
  const pixels = series.map((one) => one.pixels);
  const shown = series.some((one) => one.painted === true);
  const moved = stepsOf(pixels, (before, after) => before !== after);
  return { painted: shown, changed: movesAgain(moved) };
}
/** The steps (the first is 1) at which a series differs from the reading before it. */
const stepsOf = (series, differs) =>
  series.flatMap((one, at) => (at > 0 && differs(series[at - 1], one) ? [at] : []));
/** The steps in which a canvas's one change may fall: a scene's first frame, late under load, can pass into the second. */
const FIRST_PAINT_STEPS = 2;
/**
 * A canvas may change once: one transition from its first sampled picture to a final picture that then holds for every
 * later step, and that change must fall in the first steps. Two changes move it, and so does any in the last four,
 * since a canvas that runs for a while and stops is motion. (A change in a region is judged by `settlesEarly`.)
 */
/**
 * The readings after which an element's own activity had risen: its counted draws for a canvas, its media events for a
 * video. Reading 0 follows the window's opening, so a draw before the first sample is there.
 */
const ownRises = (opening, states, index) => {
  const series = [opening, ...states].map((one) => one[index]?.own ?? 0);
  return new Set(series.slice(1).flatMap((count, at) => (count > series[at] ? [at] : [])));
};
/** The change first seen at a step is the element's own if it did something in that step or the one before. */
const owned = (steps, rises) =>
  steps.length > 0 && steps.every((step) => rises.has(step - 1) || rises.has(step));
/**
 * A canvas or video may change once only when its own activity made the change. One nothing of its own accounts for is
 * judged as a page region is, except that a change in more than one step always refuses: only a single change at the
 * first step settles as a region does. A frame drawn is shown a moment after it is counted, hence the step before.
 */
const judgedChange = (steps, rises, total) =>
  owned(steps, rises)
    ? movesAgain(steps)
    : steps.length > 1 || (steps.length === 1 && !settlesEarly(steps, false, total));
const movesAgain = (steps) =>
  steps.length > 1 || (steps.length === 1 && steps[0] > FIRST_PAINT_STEPS);
/** One fact per watched element, and one for every canvas past the cap, which is named and not watched. */
async function mediaFacts(page, elements, all, samples, readings) {
  const media = [];
  for (const element of elements) media.push(await mediaFact(page, element, samples, readings));
  for (const beyond of all.slice(elements.length)) media.push(cappedFact(beyond));
  return media;
}
/** A canvas past the cap: named, never watched, never silently dropped. */
const cappedFact = (beyond) => ({
  selector: beyond.selector,
  kind: beyond.kind,
  backend: beyond.backend,
  adapter: null,
  allow: beyond.allow,
  painted: false,
  changed: false,
  capped: true,
});
/** The side of one cluster cell: the grid decides what touches what, never what a box is. */
const CLUSTER_CELL = 24;
/** The changed cells between two frames, each with the exact extents of the pixels it saw. */
function changedCells(before, after) {
  const cells = new Map();
  if (!sameSize(before, after)) {
    cells.set("0,0", { left: 0, top: 0, right: before.width, bottom: before.height });
    return cells;
  }
  for (let y = 0; y < before.height; y += 1) {
    for (let x = 0; x < before.width; x += 1) markCell(before, after, x, y, cells);
  }
  return cells;
}
/** One changed pixel: its cell joins the map and its exact coordinates stretch that cell's extents. */
function markCell(before, after, x, y, cells) {
  if (!differsAt(before.data, after.data, (y * before.width + x) * 4)) return;
  const key = `${Math.floor(x / CLUSTER_CELL)},${Math.floor(y / CLUSTER_CELL)}`;
  cells.set(key, stretch(cells.get(key), x, y));
}
/** A cell's extents with one more pixel folded in; a new cell starts at that pixel. */
function stretch(known, x, y) {
  if (known === undefined) return { left: x, top: y, right: x, bottom: y };
  return {
    left: Math.min(known.left, x),
    top: Math.min(known.top, y),
    right: Math.max(known.right, x),
    bottom: Math.max(known.bottom, y),
  };
}
/** The exact pixel box of every connected group of changed cells. */
function clustersOf(cells) {
  const seen = new Set();
  const boxes = [];
  for (const start of cells.keys()) {
    if (!seen.has(start)) boxes.push(growCluster(start, cells, seen));
  }
  return boxes;
}
/** One connected cluster from its first cell: the exact box its pixels cover. */
function growCluster(start, cells, seen) {
  const queue = [start];
  const box = { left: Infinity, top: Infinity, right: -1, bottom: -1 };
  seen.add(start);
  while (queue.length > 0) spread(queue.pop(), cells, seen, queue, box);
  return box;
}
/** Fold one cell's exact extents into the cluster, and queue the neighbours that join it. */
function spread(cell, cells, seen, queue, box) {
  const [gx, gy] = cell.split(",").map(Number);
  fold(box, cells.get(cell));
  for (const neighbour of NEIGHBOURS) {
    const key = `${gx + neighbour[0]},${gy + neighbour[1]}`;
    if (!cells.has(key) || seen.has(key)) continue;
    seen.add(key);
    queue.push(key);
  }
}
/** The box grown to hold one cell's extents. */
const fold = (box, one) => {
  box.left = Math.min(box.left, one.left);
  box.top = Math.min(box.top, one.top);
  box.right = Math.max(box.right, one.right);
  box.bottom = Math.max(box.bottom, one.bottom);
};
const NEIGHBOURS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
/** The cluster boxes one step changed; empty when the frames match. */
const stepBoxes = (before, after) => clustersOf(changedCells(before, after));
/** The whole viewport as a frame, which is the page a motion window sees. The caret is hidden for the window as a whole. */
const pageFrame = async (page) =>
  PNG.sync.read(await page.screenshot({ timeout: SETTLE.timeoutMs, caret: "initial" }));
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

/** The motion W-43 watches, on a cell rendered with reduce emulated: animations, rAF, and media frames. */
/** The motion block of a cell, or the failure it ended on: any throw in the window is that cell's motion failure. */
/** The sentinel colour the trace paints a token with: a value no page paints by accident (W-42). */
const sentinelFor = (index) =>
  `rgb(${String(13 + index)}, ${String(7 + index * 3)}, ${String(211 - index)})`;

/** The tags that paint nothing a reader can see, and their descendants. */
const UNPAINTED = ["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TITLE", "HEAD", "META", "LINK"];

/** The page-side reader: real computed colours first, the token trace only when a project declares tokens. */
const contrastInPage = (page) =>
  page.evaluate((unpainted) => {
    const g = globalThis;
    const roots = new Set(unpainted);
    const rgb = (value) => value.replace(/\s+/gu, " ").trim();
    const label = (element) => {
      const id = element.id === "" ? "" : `#${element.id}`;
      const classes =
        element.classList.length === 0 ? "" : `.${[...element.classList].slice(0, 2).join(".")}`;
      return `${element.tagName.toLowerCase()}${id}${classes}`;
    };
    const hidden = (style) =>
      style.display === "none" || style.visibility !== "visible" || style.opacity === "0";
    const zeroArea = (rect) => rect.width === 0 || rect.height === 0;
    const srOnly = (rect, style) =>
      rect.width <= 1 && rect.height <= 1 && style.overflow === "hidden";
    const small = (rect, style) => zeroArea(rect) || srOnly(rect, style);
    const insideUnpainted = (element) => {
      let node = element;
      while (node !== null) {
        if (roots.has(node.tagName)) return true;
        node = node.parentElement;
      }
      return false;
    };
    const visible = (element) => {
      const style = g.getComputedStyle(element);
      return (
        !hidden(style) &&
        !small(element.getBoundingClientRect(), style) &&
        !insideUnpainted(element)
      );
    };
    const stackOf = (element) => {
      const stack = [];
      let node = element;
      while (node !== null) {
        stack.push(rgb(g.getComputedStyle(node).backgroundColor));
        node = node.parentElement;
      }
      return stack;
    };
    const whyOf = (style) => {
      if (style.backgroundImage !== "none") return "background is a gradient or an image";
      if (style.backgroundBlendMode !== "normal") return "background uses a blend mode";
      if (style.mixBlendMode !== "normal")
        return `background uses blend mode ${style.mixBlendMode}`;
      return undefined;
    };
    const whyAt = (node) => (node === null ? undefined : whyOf(g.getComputedStyle(node)));
    const blocked = (element) => {
      let node = element;
      while (node !== null) {
        const why = whyAt(node);
        if (why !== undefined) return why;
        node = node.parentElement;
      }
      return undefined;
    };
    const asPair = (element, kind, colour, large, from, side = "") => {
      const base = label(element);
      const traceKey = side === "" ? base : `${base}${side}`;
      return {
        pair: {
          selector: base,
          traceKey,
          kind,
          foreground: colour,
          large,
          background: stackOf(from),
        },
      };
    };
    const pair = (element, kind, colour, large, start, side = "") => {
      const from = start ?? element;
      const why = blocked(from);
      return why === undefined
        ? asPair(element, kind, colour, large, from, side)
        : { why, selector: label(element) };
    };
    const paintsText = (walker) =>
      walker.currentNode.parentElement !== null && walker.currentNode.textContent.trim() !== "";
    const recordable = (walker) => paintsText(walker) && visible(walker.currentNode.parentElement);
    const textElements = () => {
      const found = [];
      if (g.document.body === null) return found;
      const walker = g.document.createTreeWalker(g.document.body, g.NodeFilter.SHOW_TEXT);
      while (walker.nextNode())
        if (recordable(walker)) found.push(walker.currentNode.parentElement);
      return found.slice(0, 400);
    };
    const textPair = (element) => {
      const style = g.getComputedStyle(element);
      const size = Number.parseFloat(style.fontSize);
      const weight = Number.parseInt(style.fontWeight, 10);
      return pair(
        element,
        "text",
        rgb(style.color),
        size >= 24 || (size >= 18.66 && weight >= 700),
      );
    };
    const SIDES = ["Top", "Right", "Bottom", "Left"];
    const sideStyle = (style, side) => Reflect.get(style, `border${side}Style`);
    const sideWidth = (style, side) => Number.parseFloat(Reflect.get(style, `border${side}Width`));
    const sidePainted = (style, side) =>
      sideStyle(style, side) !== "none" &&
      sideStyle(style, side) !== "hidden" &&
      sideWidth(style, side) > 0;
    const borderPairs = (element) => {
      const style = g.getComputedStyle(element);
      const parent = element.parentElement ?? element;
      return SIDES.filter((side) => sidePainted(style, side)).map((side) =>
        pair(element, "ui", rgb(Reflect.get(style, `border${side}Color`)), false, parent),
      );
    };
    const FOCUSABLE =
      "button, a[href], input:not([type='hidden']), select, textarea, [tabindex]:not([tabindex='-1'])";
    const ROLE_CONTROLS =
      "[role='button'], [role='checkbox'], [role='radio'], [role='switch'], [role='combobox'], [role='textbox'], [role='slider'], [role='tab']";
    const INTERACTIVE = `${FOCUSABLE}, ${ROLE_CONTROLS}`;
    const colourIn = (text) => {
      const found = /(?:rgba?|oklch|oklab|color|hsla?|lab|lch)\([^)]*\)/u.exec(text);
      return found === null ? undefined : found[0];
    };
    const outlined = (style) =>
      style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) > 0;
    const shadowColour = (style) => {
      if (style.boxShadow === "none") return undefined;
      const found = colourIn(style.boxShadow);
      return found === undefined ? undefined : rgb(found);
    };
    const ringColour = (style) => (outlined(style) ? rgb(style.outlineColor) : shadowColour(style));
    const insetRing = (style) => style.boxShadow !== "none" && /inset/u.test(style.boxShadow);
    function alphaPart(raw) {
      return raw.endsWith("%") ? Number.parseFloat(raw) / 100 : Number.parseFloat(raw);
    }
    function alphaIn(text) {
      const slash = /\/\s*([\d.]+%?)\s*\)\s*$/u.exec(text);
      if (slash !== null) return alphaPart(slash[1]);
      const comma = /,\s*([\d.]+%?)\s*\)\s*$/u.exec(text);
      return comma === null ? undefined : alphaPart(comma[1]);
    }
    function colorPaints(value) {
      const text = value.replace(/\s+/gu, " ").trim();
      if (text === "transparent") return false;
      const alpha = alphaIn(text);
      if (alpha !== undefined) return alpha > 0;
      return /^(?:rgb|hsl|hwb|lab|lch|oklch|oklab|color)\(/iu.test(text);
    }
    function paintsBackground(element) {
      return colorPaints(g.getComputedStyle(element).backgroundColor);
    }
    function ringUsesElementBack(style) {
      if (style.boxShadow !== "none" && insetRing(style)) return true;
      return (Number.parseFloat(style.outlineOffset) || 0) < 0;
    }
    function ringPositiveParent(element, style) {
      const offset = Number.parseFloat(style.outlineOffset) || 0;
      if (offset <= 0) return undefined;
      return { from: element.parentElement ?? element, side: "parent" };
    }
    function ringOffsetBack(element, style) {
      if (ringUsesElementBack(style)) return { from: element, side: "element" };
      return ringPositiveParent(element, style);
    }
    const ringBackgrounds = (element, style) => {
      const forced = ringOffsetBack(element, style);
      if (forced !== undefined) return [forced];
      const parent = element.parentElement ?? element;
      const targets = [{ from: parent, side: "parent" }];
      if (paintsBackground(element)) targets.push({ from: element, side: "element" });
      return targets;
    };
    const ringPair = (element) => {
      element.focus();
      try {
        const style = g.getComputedStyle(element);
        const colour = ringColour(style);
        if (colour === undefined) return [];
        const targets = ringBackgrounds(element, style);
        const tagSide = (side) => (targets.length === 1 ? "" : side);
        return targets.map(({ from, side }) =>
          pair(element, "ring", colour, false, from, tagSide(side)),
        );
      } finally {
        element.blur();
      }
    };
    const ringPairs = () =>
      [...g.document.querySelectorAll(FOCUSABLE)].filter(visible).slice(0, 80).flatMap(ringPair);
    const collect = (results) => ({
      pairs: results.flatMap((one) =>
        one === undefined || one.pair === undefined ? [] : [one.pair],
      ),
      unattributed: results.flatMap((one) =>
        one === undefined || one.why === undefined
          ? []
          : [{ selector: one.selector, reason: one.why }],
      ),
    });
    if (g.document.activeElement !== null) g.document.activeElement.blur();
    const text = collect(textElements().map(textPair));
    const controls = [...g.document.querySelectorAll(INTERACTIVE)].filter(visible).slice(0, 400);
    const borders = collect(controls.flatMap(borderPairs));
    const rings = collect(ringPairs());
    return {
      pairs: [...text.pairs, ...borders.pairs, ...rings.pairs],
      unattributed: [...text.unattributed, ...borders.unattributed, ...rings.unattributed],
    };
  }, UNPAINTED);

/** The colours a token trace maps: kind and selector to the token each pair kind was painted with. */
const traceKeyOf = (kind, selector) => `${kind}\u001e${selector}`;

const tokenTraceInPage = (page, sentinels) =>
  page.evaluate((painted) => {
    const g = globalThis;
    const rgb = (value) => value.replace(/\s+/gu, " ").trim();
    const label = (element) => {
      const id = element.id === "" ? "" : `#${element.id}`;
      const classes =
        element.classList.length === 0 ? "" : `.${[...element.classList].slice(0, 2).join(".")}`;
      return `${element.tagName.toLowerCase()}${id}${classes}`;
    };
    const tokenOf = (colour) => {
      const found = painted.find((one) => rgb(one.colour) === rgb(colour));
      return found === undefined ? undefined : found.token;
    };
    const behind = (element) => {
      let node = element;
      while (node !== null) {
        const value = g.getComputedStyle(node).backgroundColor;
        if (!/rgba\([^)]*,\s*0\)$/u.test(value)) return value;
        node = node.parentElement;
      }
      return "rgb(255, 255, 255)";
    };
    const traces = {};
    const put = (kind, selector, token, backgroundToken) => {
      if (token === undefined && backgroundToken === undefined) return;
      Object.defineProperty(traces, `${kind}\u001e${selector}`, {
        value: { token, backgroundToken },
        writable: true,
        enumerable: true,
        configurable: true,
      });
    };
    const parentOfText = (node) => {
      const parent = node.parentElement;
      if (parent === null) return undefined;
      if (node.textContent.trim() === "") return undefined;
      return parent;
    };
    const textParents = () => {
      if (g.document.body === null) return [];
      const found = [];
      const walker = g.document.createTreeWalker(g.document.body, g.NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const parent = parentOfText(walker.currentNode);
        if (parent !== undefined) found.push(parent);
      }
      return found.slice(0, 400);
    };
    const traceText = () => {
      for (const element of textParents()) {
        const style = g.getComputedStyle(element);
        put("text", label(element), tokenOf(style.color), tokenOf(behind(element)));
      }
    };
    const borderPaints = (style, side) => {
      const styleName = Reflect.get(style, `border${side}Style`);
      const width = Number.parseFloat(Reflect.get(style, `border${side}Width`));
      return styleName !== "none" && styleName !== "hidden" && width > 0;
    };
    const firstBorder = (style) => {
      for (const side of ["Top", "Right", "Bottom", "Left"]) {
        if (borderPaints(style, side)) return side;
      }
      return undefined;
    };
    const traceUi = () => {
      const ROLE_CONTROLS =
        "[role='button'], [role='checkbox'], [role='radio'], [role='switch'], [role='combobox'], [role='textbox'], [role='slider'], [role='tab']";
      const INTERACTIVE = `button, a[href], input:not([type='hidden']), select, textarea, [tabindex]:not([tabindex='-1']), ${ROLE_CONTROLS}`;
      for (const element of [...g.document.querySelectorAll(INTERACTIVE)].slice(0, 400)) {
        const style = g.getComputedStyle(element);
        const side = firstBorder(style);
        if (side === undefined) continue;
        const parent = element.parentElement ?? element;
        put(
          "ui",
          label(element),
          tokenOf(rgb(Reflect.get(style, `border${side}Color`))),
          tokenOf(behind(parent)),
        );
      }
    };
    const shadowRing = (style) => {
      if (style.boxShadow === "none") return undefined;
      const found = /(?:rgba?|oklch|oklab|color|hsla?|lab|lch)\([^)]*\)/u.exec(style.boxShadow);
      return found === null ? undefined : rgb(found[0]);
    };
    const ringColour = (style) => {
      const width = Number.parseFloat(style.outlineWidth);
      if (style.outlineStyle !== "none" && width > 0) return rgb(style.outlineColor);
      return shadowRing(style);
    };
    function alphaPart(raw) {
      return raw.endsWith("%") ? Number.parseFloat(raw) / 100 : Number.parseFloat(raw);
    }
    function alphaIn(text) {
      const slash = /\/\s*([\d.]+%?)\s*\)\s*$/u.exec(text);
      if (slash !== null) return alphaPart(slash[1]);
      const comma = /,\s*([\d.]+%?)\s*\)\s*$/u.exec(text);
      return comma === null ? undefined : alphaPart(comma[1]);
    }
    function colorPaints(value) {
      const text = value.replace(/\s+/gu, " ").trim();
      if (text === "transparent") return false;
      const alpha = alphaIn(text);
      if (alpha !== undefined) return alpha > 0;
      return /^(?:rgb|hsl|hwb|lab|lch|oklch|oklab|color)\(/iu.test(text);
    }
    function paintsRingBackground(element) {
      return colorPaints(g.getComputedStyle(element).backgroundColor);
    }
    function ringTraceUsesElement(style) {
      if (style.boxShadow !== "none" && /inset/u.test(style.boxShadow)) return true;
      return (Number.parseFloat(style.outlineOffset) || 0) < 0;
    }
    function ringTraceParent(element, style) {
      const offset = Number.parseFloat(style.outlineOffset) || 0;
      if (offset <= 0) return undefined;
      return { node: element.parentElement ?? element, side: "parent" };
    }
    function ringTraceBack(element, style) {
      if (ringTraceUsesElement(style)) return { node: element, side: "element" };
      return ringTraceParent(element, style);
    }
    const ringTraceTargets = (element, style) => {
      const forced = ringTraceBack(element, style);
      if (forced !== undefined) return [forced];
      const parent = element.parentElement ?? element;
      const targets = [{ node: parent, side: "parent" }];
      if (paintsRingBackground(element)) targets.push({ node: element, side: "element" });
      return targets;
    };
    const traceOneRing = (element) => {
      element.focus();
      try {
        const style = g.getComputedStyle(element);
        const colour = ringColour(style);
        if (colour === undefined) return;
        const base = label(element);
        const targets = ringTraceTargets(element, style);
        const tagSide = (side) => (targets.length === 1 ? "" : side);
        for (const { node, side } of targets) {
          const key = tagSide(side) === "" ? base : `${base}${side}`;
          put("ring", key, tokenOf(colour), tokenOf(behind(node)));
        }
      } finally {
        element.blur();
      }
    };
    const traceRings = () => {
      const FOCUSABLE =
        "button, a[href], input:not([type='hidden']), select, textarea, [tabindex]:not([tabindex='-1'])";
      if (g.document.activeElement !== null) g.document.activeElement.blur();
      for (const element of [...g.document.querySelectorAll(FOCUSABLE)].slice(0, 80)) {
        traceOneRing(element);
      }
    };
    traceText();
    traceUi();
    traceRings();
    return traces;
  }, sentinels);

/** A colour as culori reads it, in sRGB with its alpha, or undefined. */
const parsedColour = (culori, text) => {
  const parsed = culori.parse(text);
  if (parsed === undefined) return undefined;
  const rgb = culori.converter("rgb")(parsed);
  return { r: rgb.r, g: rgb.g, b: rgb.b, a: rgb.alpha ?? 1 };
};

/** One colour over another, source-over, in sRGB channels. */
const overColour = (above, below) => ({
  r: above.r * above.a + below.r * (1 - above.a),
  g: above.g * above.a + below.g * (1 - above.a),
  b: above.b * above.a + below.b * (1 - above.a),
  a: above.a + below.a * (1 - above.a),
});

/** A colour as the CSS the report carries. */
const cssColour = (colour) => {
  const channel = (value) => Math.round(Math.min(1, Math.max(0, value)) * 255);
  return `rgb(${String(channel(colour.r))}, ${String(channel(colour.g))}, ${String(channel(colour.b))})`;
};

/**
 * The painted background behind a pair: the stack the page read, composited from the bottom up with source-over,
 * stopping at the first opaque layer. A single layer is kept verbatim.
 */
const WHITE = "rgb(255, 255, 255)";

/** The parsed layers of a stack that paint anything at all. */
const paintedLayers = (culori, stack) =>
  stack.map((one) => parsedColour(culori, one)).filter((one) => one !== undefined && one.a > 0);

/**
 * The stack composited bottom-up: layers below the first opaque one are irrelevant, and every layer above it lands
 * over what is under it, which is what a translucent card over a page background paints.
 */
const blendStack = (painted) => {
  const floor = painted.findIndex((one) => one.a >= 1);
  const relevant =
    floor === -1 ? [...painted, { r: 1, g: 1, b: 1, a: 1 }] : painted.slice(0, floor + 1);
  const bottom = relevant[relevant.length - 1] ?? { r: 1, g: 1, b: 1, a: 1 };
  return relevant
    .slice(0, -1)
    .reverse()
    .reduce((under, layer) => overColour(layer, under), bottom);
};

const backgroundOf = (culori, stack) => {
  const painted = paintedLayers(culori, stack);
  if (painted.length === 0) return { colour: WHITE };
  if (stack.length === 1) return { colour: stack[0] ?? WHITE };
  return { colour: cssColour(blendStack(painted)) };
};

/** A pair with its composited background, and the token each side was painted with when the trace ran. */
const tokenPart = (trace) => (trace.token === undefined ? {} : { token: trace.token });
/** The background token, when the trace found one: it already names the nearest painted layer. */
const backgroundTokenPart = (trace) =>
  trace.backgroundToken === undefined ? {} : { backgroundToken: trace.backgroundToken };

const pairWithBackground = (culori, pair, traces) => {
  const back = backgroundOf(culori, pair.background);
  const lookup = pair.traceKey ?? pair.selector;
  const traceKey = traceKeyOf(pair.kind, lookup);
  const trace = (Object.hasOwn(traces, traceKey) ? Reflect.get(traces, traceKey) : undefined) ?? {};
  const tokens = { ...tokenPart(trace), ...backgroundTokenPart(trace) };
  return {
    selector: pair.selector,
    kind: pair.kind,
    large: pair.large,
    foreground: pair.foreground,
    background: back.colour,
    ...tokens,
  };
};

/** The tokens a request asks the trace to paint, or none, which runs the render mode. */
const tokensOf = (request) => request.tokens ?? [];

/**
 * The contrast trace (WEB_TOPS.md sections 7 and 9): every text node, focus ring and UI boundary with the nearest
 * painted background behind it, read from the untouched page; a project's tokens are then traced with one adopted
 * style sheet, in a `finally`, so a policy that refuses injected tags never sees one and no measured colour moves.
 */
async function contrastOf(page, cell, tokens) {
  const measured = await contrastInPage(page);
  const culori = await import("culori");
  const sentinels = tokens.map((token, index) => ({ token, colour: sentinelFor(index) }));
  const traces = sentinels.length === 0 ? {} : await withSentinels(page, sentinels);
  const theme = cell.theme === null ? "default" : cell.theme.scheme;
  const clause = (one) => ({ ...one, theme, route: cell.route });
  return {
    contrast: {
      mode: sentinels.length === 0 ? "render" : "sentinel",
      pairs: measured.pairs.map((one) => clause(pairWithBackground(culori, one, traces))),
      unattributed: measured.unattributed.map(clause),
    },
  };
}

/** Runs the token trace with a constructed style sheet adopted into the document, and takes it off again. */
async function withSentinels(page, sentinels) {
  await page.evaluate((painted) => {
    const g = globalThis;
    const sheet = new g.CSSStyleSheet();
    const css = painted.map(({ token, colour }) => `${token}: ${colour} !important;`).join("\n");
    // Every element, not just :root: an inherited !important never beats a direct declaration on body or a card.
    sheet.replaceSync(`:root, * { ${css} }`);
    g.__webtopsSentinelSheet = sheet;
    g.document.adoptedStyleSheets = [...g.document.adoptedStyleSheets, sheet];
  }, sentinels);
  try {
    return await tokenTraceInPage(page, sentinels);
  } finally {
    await page.evaluate(() => {
      const g = globalThis;
      const sheet = g.__webtopsSentinelSheet;
      g.document.adoptedStyleSheets = g.document.adoptedStyleSheets.filter((one) => one !== sheet);
      g.__webtopsSentinelSheet = undefined;
    });
  }
}

async function motionFacts(page, cell, motionAllow) {
  try {
    return await motionOf(page, cell, motionAllow);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      motion: {
        windowMs: MOTION_WINDOW_MS,
        animations: [],
        raf: 0,
        pageChanged: false,
        samples: 0,
        regions: [],
        runningAtEnd: false,
        media: [],
        activity: [],
        motionFailed: message.slice(0, 300),
      },
    };
  }
}
async function motionOf(page, cell, motionAllow) {
  if (!cell.reducedMotion) return {};
  // An `unseen_activity` entry accepts only what no screenshot showed: a change that is seen is judged without it.
  const seen = motionAllow.filter((one) => one.unseen_activity !== true);
  const before = await windowStart(page, seen, motionAllow);
  const {
    frames: samples,
    layouts,
    states,
    reads,
    opening,
  } = await sampledWindow(page, seen, motionAllow);
  const rafAfter = await page.evaluate(() => globalThis.__webtopsRaf ?? 0);
  const running = await animationsOf(page, seen);
  const regions = regionsOf(
    samples,
    layouts,
    seen,
    running.length > 0,
    scaleOf(samples, before.viewport),
  );
  const media = await mediaFacts(page, before.elements, before.all, samples, { states, opening });
  const watched = new Set(before.elements.map((one) => one.selector));
  return {
    motion: {
      windowMs: MOTION_WINDOW_MS,
      animations: before.animations,
      raf: rafAfter - before.raf,
      pageChanged: samples.some((frame, at) => at > 0 && changedPixels(samples[at - 1], frame) > 0),
      samples: samples.length,
      // A canvas or video is judged by its own frames: the region its pixels make is not judged a second time.
      regions: regions.filter((one) => !watched.has(one.selector)),
      // Ruling B: only motion still going at the end counts.
      runningAtEnd: running.length > 0,
      unmatchedAllow: before.unmatched,
      media,
      activity: await trailingActivity(page, reads, motionAllow),
    },
  };
}
/** What the window records before it samples: the animations, the rAF count and the media it will watch. */
async function windowStart(page, motionAllow, entries) {
  const unmatched = await unmatchedAllow(page, entries);
  return {
    unmatched,
    animations: await animationsOf(page, motionAllow),
    raf: await page.evaluate(() => globalThis.__webtopsRaf ?? 0),
    elements: await mediaElements(page, motionAllow),
    viewport: viewportOf(page),
    all: await mediaOpportunities(page, motionAllow),
  };
}
/** The allow entries that match nothing; a selector the browser cannot parse ends the window as a failure. */
const unmatchedAllow = (page, motionAllow) =>
  page.evaluate((allow) => {
    const missing = [];
    for (const one of allow) {
      let found;
      try {
        found = document.querySelector(one.selector);
      } catch (error) {
        throw new Error(`motion_allow selector is not a selector: ${String(error)}`, {
          cause: error,
        });
      }
      if (found === null) missing.push(one.selector);
    }
    return missing;
  }, motionAllow);
/** Every element's name, acknowledgement and border box, open shadow roots walked: what a cluster is named from. */
const layoutOf = (page, motionAllow) =>
  page.evaluate((allow) => {
    const entries = [];
    const name = (element) => {
      const id = element.id === "" ? "" : `#${element.id}`;
      const classes =
        element.classList.length === 0 ? "" : `.${[...element.classList].slice(0, 2).join(".")}`;
      return `${element.tagName.toLowerCase()}${id}${classes}`;
    };
    const ackOf = (element) => {
      const entry = allow.find((one) => element.closest(one.selector) !== null);
      return entry === undefined
        ? null
        : { source: "layers.rendered.motion_allow", reason: entry.reason };
    };
    const record = (element) => {
      const rect = element.getBoundingClientRect();
      entries.push({
        selector: name(element),
        allow: ackOf(element),
        box: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
      });
    };
    const walk = (element) => {
      if (element !== document.documentElement && element !== document.body) record(element);
      if (element.shadowRoot !== null) visit(element.shadowRoot);
    };
    const visit = (root) => {
      for (const element of root.querySelectorAll("*")) walk(element);
    };
    visit(document);
    return entries;
  }, motionAllow);
/**
 * The window's samples with the caret hidden for all of them. The rig's sheet is adopted once, before the first step
 * and before the recorder starts watching sheets, and taken off after the last sample: adopting and removing it around
 * every screenshot made a still page change by a pixel or two in every step. The caret is read at each sample with the
 * sheet switched off for that one synchronous read (see the recorder's `caret`), never inferred from what changed.
 */
async function sampledWindow(page, motionAllow, entries) {
  const opening = await mediaStates(page);
  await adoptCaretSheet(page);
  try {
    await page.evaluate(WATCH_SHEETS);
    return { ...(await sampled(page, motionAllow, entries)), opening };
  } finally {
    await removeCaretSheet(page);
  }
}
/** The window's samples, one every step: the last two decide the regions, the whole run decides pageChanged. */
async function sampled(page, motionAllow, entries) {
  const frames = [];
  const layouts = [];
  const states = [];
  const reads = [];
  for (let index = 0; index < MOTION_SAMPLES; index += 1) {
    layouts.push(await layoutOf(page, motionAllow));
    frames.push(await pageFrame(page));
    layouts.push(await layoutOf(page, motionAllow));
    states.push(await mediaStates(page));
    reads.push(await page.evaluate(READ_ACTIVITY, entries));
    if (index < MOTION_SAMPLES - 1) await sleep(MOTION_STEPS[index]);
  }
  return { frames, layouts, states, reads };
}
/** Every canvas and video's own reading, in page order: the series an off-screen element is judged on. */
const mediaStates = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("canvas, video")].map((node) => ({
      ...(node.tagName === "VIDEO"
        ? globalThis.__webtopsVideoState(node)
        : globalThis.__webtopsCanvasState(node)),
      own: globalThis.__webtopsActivity.ownOf(node),
    })),
  );
/**
 * The regions the window changed. Every step is compared, so a slow step cannot hide between two samples, and the
 * last step is what decides whether the motion is still going: a change that stopped before the end moves nothing.
 */
function regionsOf(samples, layouts, motionAllow, runningAtEnd, scale) {
  const boxes = changedBoxes(samples);
  if (boxes.length === 0 || settlesEarly(changedSteps(boxes), runningAtEnd, samples.length))
    return [];
  const names = new Map();
  for (const one of boxes) {
    const region = attributeCluster(one.box, one.last, layouts, scale);
    names.set(region.selector, { ...region, changed: true });
  }
  return [...names.values()];
}
/** The smallest element whose box, in either frame of the step, holds the cluster within four pixels. */
function attributeCluster(box, step, layouts, scale) {
  const scaled = scaleBox(box, scale);
  const coverage = [...coverageOf(layouts, step).values()];
  const holders = coverage.filter((one) => holds(one.box, scaled));
  if (holders.length === 0) return overlapped(coverage, scaled);
  const smallest = holders.sort((one, other) => area(one.box) - area(other.box))[0];
  return { selector: smallest.selector, changed: true, allow: smallest.allow };
}
/** The four layouts that bracket a step: both sides of the frame before it and both sides of the frame. */
function framesAround(layouts, step) {
  const at = (index) => layouts[index] ?? [];
  return [...at(step * 2 - 2), ...at(step * 2 - 1), ...at(step * 2), ...at(step * 2 + 1)];
}
/** The smallest non-root element whose box overlaps the cluster, or the page when none does. */
function overlapped(coverage, box) {
  const sharing = coverage.filter((one) => overlaps(one.box, box));
  if (sharing.length === 0) return { selector: "body", changed: true, allow: null };
  const smallest = sharing.sort((one, other) => area(one.box) - area(other.box))[0];
  return { selector: smallest.selector, changed: true, allow: smallest.allow };
}
/** Whether two boxes share any area. */
const overlaps = (rect, box) => across(rect, box) && down(rect, box);
/** Their horizontal spans intersect. */
const across = (rect, box) => rect.left < box.right && rect.right > box.left;
/** Their vertical spans intersect. */
const down = (rect, box) => rect.top < box.bottom && rect.bottom > box.top;
/** One entry per element, its box the union of the boxes it held in either frame of the step. */
function coverageOf(layouts, step) {
  const coverage = new Map();
  for (const one of framesAround(layouts, step)) {
    coverage.set(one.selector, mergeOne(coverage.get(one.selector), one));
  }
  return coverage;
}
/** One element's entry, with this frame's box folded into the box it already held. */
const mergeOne = (known, one) => ({
  selector: one.selector,
  allow: known?.allow ?? one.allow,
  box: known === undefined ? one.box : union(known.box, one.box),
});
/** The box that holds both, so an element that moved between frames is covered by one box. */
const union = (one, other) => ({
  left: Math.min(one.left, other.left),
  top: Math.min(one.top, other.top),
  right: Math.max(one.right, other.right),
  bottom: Math.max(one.bottom, other.bottom),
});
/** Whether a rect holds the cluster, with four pixels of tolerance for rounding and transforms. */
const holds = (rect, box) =>
  rect.left <= box.left + CLUSTER_TOLERANCE &&
  rect.top <= box.top + CLUSTER_TOLERANCE &&
  rect.right >= box.right - CLUSTER_TOLERANCE &&
  rect.bottom >= box.bottom - CLUSTER_TOLERANCE;
/** The tolerance a cluster is attributed with, in CSS pixels. */
const CLUSTER_TOLERANCE = 6;
/** The area a rect covers, which decides the smallest holder. */
const area = (rect) => Math.max(0, rect.right - rect.left) * Math.max(0, rect.bottom - rect.top);
/** Screenshot pixels to CSS pixels: one to one unless the device pixel ratio differs. */
const scaleOf = (samples, viewport) => {
  const first = samples.at(0);
  return first === undefined || first.width === 0 ? 1 : viewport.width / first.width;
};
/** A screenshot box in CSS pixels. */
const scaleBox = (box, scale) => ({
  left: box.left * scale,
  top: box.top * scale,
  right: box.right * scale,
  bottom: box.bottom * scale,
});
/** Every cluster each step changed, in order: the last step decides whether the motion is still going. */
function changedBoxes(samples) {
  const boxes = [];
  for (let index = 1; index < samples.length; index += 1) {
    boxes.push(...stepClusters(samples, index, boxes[0]?.first));
  }
  return boxes;
}
/** One step's clusters, each carrying the step the motion started on. */
function stepClusters(samples, index, started) {
  const first = started ?? index;
  return stepBoxes(samples[index - 1], samples[index]).map((box) => ({ box, first, last: index }));
}
/** The last steps of the window: a change seen inside this many is still going, however its period falls. */
const TRAILING_STEPS = 4;
/** The distinct steps that changed anything, in order. */
const changedSteps = (boxes) =>
  [...new Set(boxes.map((one) => one.last))].sort((one, other) => one - other);
/**
 * Ruling B, tightened to one change: a region settles only when it changed in one step, nothing runs at the end, that
 * one change was first seen in the first step, and it went quiet for the trailing four steps. A second change, an
 * intro that paints several pictures early, a gap, a late start or a running animation refuses, at every phase.
 */
const settlesEarly = (steps, runningAtEnd, total) =>
  !runningAtEnd && steps.length === 1 && steps[0] <= 1 && steps[0] < total - TRAILING_STEPS;
/**
 * W-42's trace, last in a render so its sentinels never reach the motion window or the focus walk. A reduced
 * motion cell is read by the motion window alone; the trace belongs to the theme cells.
 */
const tracedContrast = async (page, cell, request) =>
  cell.reducedMotion ? {} : contrastOf(page, cell, tokensOf(request));
/** What a reduce cell records from before the page's scripts: the recorder first, so its frames are not in the count. */
async function motionScripts(context, cell) {
  if (!cell.reducedMotion) return;
  await context.addInitScript(ACTIVITY_RECORDER);
  await context.addInitScript(RAF_COUNTER);
}

async function renderOnce(browser, cell, request) {
  const started = Date.now();
  const context = await browser.newContext({
    viewport: { width: cell.width, height: cell.height },
    reducedMotion: cell.reducedMotion ? "reduce" : "no-preference",
    ...colorScheme(cell.theme),
  });
  try {
    await applyTheme(context, cell.theme);
    await context.addInitScript(BLANK_CANVAS);
    await context.addInitScript(CONTEXT_RECORDER);
    await motionScripts(context, cell);
    await context.addInitScript(FOCUS_HELPERS);
    const page = await context.newPage();
    const response = await page.goto(cell.url, { waitUntil: "load", timeout: SETTLE.timeoutMs });
    const outcome = await settleTo(page, started);
    await ensureThemeOnPage(page, cell.theme);
    const facts = {
      settled: outcome.settled,
      elapsedMs: Date.now() - started,
      inFlight: outcome.inFlight,
      ...outcome.sample,
      // G3's overflow recording rides on the same render as the motion window.
      overflow: await overflowOf(page, request.exempt),
    };
    return {
      status: statusOf(response),
      facts,
      ...(await focusOf(page, cell)),
      ...(await motionFacts(page, cell, request.motionAllow)),
      ...(await tracedContrast(page, cell, request)),
    };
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
    Reflect.get(first, key) === Reflect.get(second, key)
      ? []
      : [`${label} ${String(Reflect.get(first, key))} vs ${String(Reflect.get(second, key))}`],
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

/** What one render saw per cell rather than per render: the keyboard walk, the motion window and the contrast trace. */
const singlesOf = (render) => ({
  ...(render.focus === undefined ? {} : { focus: render.focus }),
  ...(render.motion === undefined ? {} : { motion: render.motion }),
  ...(render.contrast === undefined ? {} : { contrast: render.contrast }),
});
/** One cell: two renders, whether they agree, and the full facts either way. */
async function renderCell(browser, cell, origin) {
  const first = await renderOnce(browser, cell, request);
  const second = await renderOnce(browser, cell, request);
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
    // The walk and the motion window are facts about the cell, not about one render: they are written once.
    ...singlesOf(first),
  };
  return agreed ? row : { ...row, reason: disagreement(facts) };
}

async function renderAll() {
  const origin = new URL(request.cells[0]?.url ?? "http://127.0.0.1/").origin;
  const browser = await chromium.launch(chromiumLaunchOptions());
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
    `${JSON.stringify(
      { version: 1, origin, settle: SETTLE, exempt: request.exempt, cells },
      null,
      2,
    )}\n`,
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
