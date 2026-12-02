import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { judgeContrast } from "../contrast/judge.ts";
import { isReport as isContrastReport } from "../contrast/report.ts";
import type { ContrastFacts } from "../contrast/types.ts";
import { FOCUS_DIFF_MIN, judgeFocus } from "../focus/judge.ts";
import { judgeMotion } from "../motion/judge.ts";
import { isReport as isMotionReport } from "../motion/report.ts";
import type { MotionFacts, MotionMedia } from "../motion/types.ts";
import { isReport as isFocusReport } from "../focus/report.ts";
import type { FocusFacts, FocusReport } from "../focus/types.ts";
import { realExec } from "../../gate/exec.ts";
import { cfg, tempProject } from "../../gate/testkit.ts";
import type { LayerContext } from "../../gate/types.ts";
import { driverRequest, writeRequest } from "./request.ts";
import type { Cell, CellTheme, SettleSettings } from "./types.ts";
const KIT = resolve(import.meta.dirname, "../../..");
/** A browser run proves the settle rule; it kills no mutant a stand-in does and is too slow to repeat (R112). */
const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;
const settle: SettleSettings = { quietMs: 40, stableSamples: 2, sampleMs: 20, timeoutMs: 2500 };
const made: (() => void)[] = [];
const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const cleanup of made.splice(0)) cleanup();
});
const PAGE = (body: string): string =>
  `<!doctype html><html><head><style>html[data-theme="dark"] .box { width: 300px; } .box { width: 100px; height: 20px; }</style></head><body>${body}</body></html>`;
const NARROW = "<!doctype html><html><head></head><body>";
/**
 * A page whose own inline script records the theme it saw when it ran in the width of an element, so the layout itself
 * says whether the theme was there before the script: attribute light 200, attribute dark 340, class light 180, class
 * dark 300, prefers-color-scheme dark 380, and 100 when the script saw nothing.
 */
const PRESCRIPT = [
  "const root = document.documentElement;",
  'const attr = root.getAttribute("data-theme");',
  'const klass = [...root.classList].find((one) => one.startsWith("theme-"));',
  'const media = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";',
  'const width = attr === "dark" ? 340 : attr === "light" ? 200 : klass === "theme-dark" ? 300 : klass === "theme-light" ? 180 : media === "dark" ? 380 : 100;',
  'document.querySelector(".marker").style.width = width + "px";',
].join("\n");
const prescriptPage = (): string =>
  `${NARROW}<div class="marker" style="height: 20px"></div><script>${PRESCRIPT}</script></body></html>`;
/** The page that never stops moving: an element whose width follows a timer. */
const movingPage = (): string =>
  PAGE(
    '<div class="box"></div><script>setInterval(() => { const box = document.querySelector(".box"); box.style.width = (Math.random() * 500).toFixed(1) + "px"; }, 20);</script>',
  );
/** The page that answers a different width on each request, so two renders of it disagree. */
const flipPage = (requests: number): string =>
  `${NARROW}<div style="width: ${String(120 + requests * 40)}px; height: 20px"></div></body></html>`;
/** Four pages: one settles, one never stops moving, one answers a different width per request, and one reads its theme in script. */
/** Two pages wider than a 320 px viewport: a plain block, and a table that may scroll sideways by law. */
const WIDE_PAGE = `${NARROW}<div class="gallery" style="width: 400px; height: 20px"></div></body></html>`;
const TABLE_PAGE = `${NARROW}<table style="width: 400px"><tr><td>prices</td></tr></table></body></html>`;
/** Two tabbables with no focus indicator of any kind: outline off, and nothing else drawn on focus. */
const NO_RING =
  '<!doctype html><html><head><style>a,button { outline: none; }</style></head><body><a id="one" href="#one">one</a><button>two</button></body></html>';
/** The same page, whose focus indicator is a box shadow alone (no outline at all). */
const BOX_SHADOW_RING =
  '<!doctype html><html><head><style>a,button { outline: none; } button:focus-visible { box-shadow: 0 0 0 3px #000; } a:focus-visible { box-shadow: 0 0 0 3px #000; }</style></head><body><a id="one" href="#one">one</a><button>two</button></body></html>';
/**
 * QA's FOCUS-IFRAME probe: a focusable iframe whose content holds a ringed button. The walk cannot see inside the
 * frame, so the cell must be unjudged, never passed.
 */
const FRAMED =
  '<!doctype html><html><head><style>iframe { width: 320px; height: 120px; border: 0; }</style></head><body><iframe id="f" srcdoc="<button id=in style=\'outline: 3px solid #000\'>inside</button>"></iframe></body></html>';
/** QA's shadow-root frame probe: a ringed o1, a shadow host holding an iframe, then an unringed o2. */
const SHADOW_FRAMED =
  '<!doctype html><html><head><style>#o1:focus { outline: 3px solid #000; } #o2 { outline: none; }</style></head><body><button id="o1">one</button><div id="host"></div><button id="o2">two</button><script>const host = document.getElementById("host"); const root = host.attachShadow({ mode: "open" }); const frame = document.createElement("iframe"); frame.id = "f"; frame.srcdoc = "<button id=in style=\'outline: 3px solid #000\'>inside</button>"; root.append(frame);</script></body></html>';
/** Two tabbables in one shadow root: they must both be measured, never read as a trap. */
const SHADOW_PAIR =
  '<!doctype html><html><head><style>button { outline: 3px solid #000; }</style></head><body><div id="host"></div><script>const host = document.getElementById("host"); const root = host.attachShadow({ mode: "open" }); for (const id of ["s1", "s2"]) { const one = document.createElement("button"); one.id = id; one.textContent = id; root.append(one); }</script></body></html>';
/** QA's closed shadow root: a host whose root holds an iframe, then a ringless o2 behind it. */
const CLOSED_FRAMED =
  '<!doctype html><html><head><style>#o2 { outline: none; }</style></head><body><div id="host"></div><button id="o2">two</button><script>const host = document.getElementById("host"); const root = host.attachShadow({ mode: "closed" }); const frame = document.createElement("iframe"); frame.id = "f"; frame.srcdoc = "<button style=\'outline: 3px solid #000\'>inside</button>"; root.append(frame);</script></body></html>';
/** A page whose frames are never reached: a hidden one and a tabindex=-1 one, beside two ringed links. */
const UNREACHED_FRAMES =
  '<!doctype html><html><head><style>a:focus { outline: 3px solid #000; } iframe { width: 10px; height: 10px; }</style></head><body><a id="one" href="#one">one</a><iframe hidden srcdoc="<button>hidden</button>"></iframe><iframe tabindex="-1" srcdoc="<button>sidelined</button>"></iframe><a id="two" href="#two">two</a></body></html>';
/** A button that hands focus to the body when it takes it, so the tab order is left in the middle. */
const TO_BODY =
  '<!doctype html><html><head><style>#o1:focus { outline: 3px solid #000; } #mover { outline: none; } #o2 { outline: none; }</style></head><body><button id="o1">one</button><button id="mover">mover</button><button id="o2">two</button><script>document.getElementById("mover").addEventListener("focus", () => document.activeElement.blur());</script></body></html>';
/** A list whose second link draws no indicator: the names must tell the two links apart. */
const LIST_LINKS =
  '<!doctype html><html><head><style>a:focus { outline: 3px solid #000; } li.bare a:focus { outline: none; }</style></head><body><ul><li><a href="#a">first</a></li><li class="bare"><a href="#b">second</a></li></ul></body></html>';
/** Two named sections with plain buttons: the id ancestor is part of the name, so the twins cannot collide. */
const NAMED_SECTIONS =
  '<!doctype html><html><head><style>#a button:focus-visible { outline: 3px solid #000; } #b button:focus-visible { outline: none; }</style></head><body><section id="a"><button>one</button></section><section id="b"><button>two</button></section></body></html>';
/** Two shadow hosts holding plain buttons: a shadow child has no parentElement, and the host names it. */
const SHADOW_TWINS =
  '<!doctype html><html><body><div id="h1"></div><div id="h2"></div><script>for (const id of ["h1", "h2"]) { const host = document.getElementById(id); const root = host.attachShadow({ mode: "open" }); const style = document.createElement("style"); style.textContent = id === "h1" ? "button:focus-visible { outline: 3px solid #000; }" : "button:focus-visible { outline: none; }"; const one = document.createElement("button"); one.textContent = id; root.append(style, one); }</script></body></html>';
/** Two shadow hosts that each hold a button with the same id: the id is only unique inside its own root. */
const SHADOW_SCOPED_IDS =
  '<!doctype html><html><body><div id="h1"></div><div id="h2"></div><script>for (const id of ["h1", "h2"]) { const host = document.getElementById(id); const root = host.attachShadow({ mode: "open" }); const style = document.createElement("style"); style.textContent = id === "h1" ? "button:focus-visible { outline: 3px solid #000; }" : "button:focus-visible { outline: none; }"; const one = document.createElement("button"); one.id = "close"; one.textContent = id; root.append(style, one); }</script></body></html>';
/** Two components whose buttons sit one div deep: the host prefix must reach them there. */
const DEEP_TWINS =
  '<!doctype html><html><body><div id="h1"></div><div id="h2"></div><script>for (const id of ["h1", "h2"]) { const host = document.getElementById(id); const root = host.attachShadow({ mode: "open" }); const style = document.createElement("style"); style.textContent = id === "h1" ? "button:focus-visible { outline: 3px solid #000; }" : "button:focus-visible { outline: none; }"; const wrap = document.createElement("div"); const one = document.createElement("button"); one.textContent = id; wrap.append(one); root.append(style, wrap); }</script></body></html>';
/** The same, one div deep with a shared id: the id names nothing outside its own root. */
const DEEP_SCOPED_IDS =
  '<!doctype html><html><body><div id="h1"></div><div id="h2"></div><script>for (const id of ["h1", "h2"]) { const host = document.getElementById(id); const root = host.attachShadow({ mode: "open" }); const style = document.createElement("style"); style.textContent = id === "h1" ? "button:focus-visible { outline: 3px solid #000; }" : "button:focus-visible { outline: none; }"; const wrap = document.createElement("div"); const one = document.createElement("button"); one.id = "close"; one.textContent = id; wrap.append(one); root.append(style, wrap); }</script></body></html>';
/** Two elements that share one id inside one root: the id is not unique, so neither may print it. */
const SHARED_ID =
  '<!doctype html><html><head><style>#a:focus-visible { outline: 3px solid #000; }</style></head><body><button id="dup">first</button><button id="dup">second</button></body></html>';
/** A ringed control whose id holds a double quote: the name lookup must not throw on it. */
const QUOTED_ID =
  '<!doctype html><html><head><style>button:focus-visible { outline: 3px solid #000; }</style></head><body><button id=\'say"hi\'>quoted</button><button id="after">after</button></body></html>';
/** o1 is replaced by its clone between Tabs: the name repeats, the node does not. */
/**
 * x has no ring, so the walk must refuse at it. When b takes focus, x is replaced in place by a y that focuses itself:
 * the second Tab stop carries x's name without being x, which is the name that must not buy a pass.
 */
const SWAPPED_ON_FOCUS =
  '<!doctype html><html><head><style>button:focus-visible { outline: none; } #b:focus-visible { outline: 3px solid #000; }</style></head><body><button>x</button><button id="b">b</button><script>const b = document.getElementById("b"); b.addEventListener("focus", () => { const x = b.previousElementSibling; const y = document.createElement("button"); y.textContent = "x"; y.addEventListener("blur", () => y.focus()); x.replaceWith(y); y.blur(); y.focus(); });</script></body></html>';
/** A ring that hangs on the presence of a style attribute: adding one anywhere would turn a pass into a false one. */
const STYLE_ATTRIBUTE_RING =
  '<!doctype html><html><head><style>button:focus-visible { outline: none; } button[style]:focus-visible { outline: 3px solid #000; }</style></head><body><button id="plain">plain</button><button id="styled" style="color: #000">styled</button></body></html>';
/** A ring for every control that carries no style attribute: the walk must not give this one one. */
const NOT_STYLE_RING =
  '<!doctype html><html><head><style>button:focus-visible { outline: none; } button:not([style]):focus-visible { outline: 3px solid #000; }</style></head><body><button id="bare">bare</button></body></html>';
const NO_RING_EDITABLE =
  '<!doctype html><html><head><style>input, [contenteditable] { outline: none; }</style></head><body><input id="field"><div id="ed" contenteditable="true">text</div></body></html>';
/** An input whose own inline style pins the caret with !important: the sheet cannot hide it, and the walk must not write. */
const INLINE_CARET =
  '<!doctype html><html><head><style>button:focus-visible { outline: 3px solid #000; }</style></head><body><input id="pin" style="caret-color: red !important"><button id="good">good</button></body></html>';
/** A zone the page watches for any mutation at all, and a ring outside it that the watcher removes if one fires. */
const NO_MUTATIONS =
  '<!doctype html><html><head><style>#zone input, #zone textarea, #zone [contenteditable] { outline: none; } #keeper:focus-visible { outline: 3px solid #000; } body[data-mutated] #keeper:focus-visible { outline: none; }</style></head><body><main id="zone"><input id="one"><textarea id="two"></textarea><div id="three" contenteditable="true">text</div><div id="host"></div></main><button id="keeper">keeper</button><script>const host = document.getElementById("host"); const root = host.attachShadow({ mode: "open" }); const inner = document.createElement("input"); inner.id = "shadow"; root.append(inner); const observed = document.getElementById("zone"); new MutationObserver(() => { document.body.dataset.mutated = "1"; }).observe(observed, { attributes: true, childList: true, characterData: true, subtree: true });</script></body></html>';
/** Rings that hang on a style attribute or on being editable: the walk must judge them by the page's own state. */
const INPUT_STYLE_RING =
  '<!doctype html><html><head><style>input:focus-visible { outline: none; } input[style]:focus-visible { outline: 3px solid #000; }</style></head><body><input id="field" style="color: #000"></body></html>';
const EDITABLE_RING =
  '<!doctype html><html><head><style>[contenteditable]:focus-visible { outline: 3px solid #000; }</style></head><body><div id="ed" contenteditable="true">text</div></body></html>';
/** A shadow input whose own page rule pins the caret: the walk must not read a caret as a ring. */
const SHADOW_CARET =
  '<!doctype html><html><head><style>input { outline: none; }</style></head><body><div id="host"></div><script>const root = document.getElementById("host").attachShadow({ mode: "open" }); const inner = document.createElement("input"); inner.id = "inside"; root.append(inner);</script></body></html>';
/** A page rule that pins the caret with a space before !important, and one that names an id the sheet excludes. */
const CARET_RULE_PIN =
  '<!doctype html><html><head><style>input { outline: none; } #t { caret-color: #00f ! important; }</style></head><body><input id="t"></body></html>';
/** The id the sheet's chain leaves out, so its caret cannot be hidden and it is not judged. */
const CARET_SKIP_ID =
  '<!doctype html><html><head><style>input { outline: none; } #wt-z1 { caret-color: #f00 !important; }</style></head><body><input id="wt-z1"></body></html>';
/** A shadow root that appears after the walk has started, and a page that drops every adopted sheet on first focus. */
const LATE_ROOT =
  '<!doctype html><html><head><style>input { outline: none; }</style></head><body><div id="host"></div><script>const host = document.getElementById("host"); host.attachShadow({ mode: "open" }).append(document.createElement("span")); document.addEventListener("focusin", () => { document.adoptedStyleSheets = []; }, { once: true });</script></body></html>';
/** A host that is not focusable and holds a closed root: focus lands inside a root the walk cannot read. */
const CLOSED_HOST =
  '<!doctype html><html><head><style>input { outline: 3px solid #000; }</style></head><body><div id="host" tabindex="-1"></div><script>const root = document.getElementById("host").attachShadow({ mode: "closed" }); const inner = document.createElement("input"); root.append(inner); document.addEventListener("keydown", (event) => { if (event.key !== "Tab") return; event.preventDefault(); inner.focus(); });</script></body></html>';
/** A closed, delegating root around an input that paints its own caret, on a host that is itself focusable. */
const closedField = (tag: string): string =>
  `<!doctype html><html><body><${tag} id="field" tabindex="0"></${tag}><script>const host = document.getElementById("field"); const root = host.attachShadow({ mode: "closed", delegatesFocus: true }); const inner = document.createElement("input"); inner.id = "inner"; inner.value = "x"; root.append(inner); document.addEventListener("keydown", (event) => { if (event.key !== "Tab") return; event.preventDefault(); inner.focus(); });</script></body></html>`;
const CLOSED_DIV = closedField("div");
const CLOSED_FIELD = closedField("my-field");
/** A panel the script focuses, which no Tab reaches: the walk met focus outside the tab order. */
const SCRIPT_PANEL =
  '<!doctype html><html><head><style>#panel { outline: 3px solid #000; }</style></head><body><button id="first">first</button><div id="panel" tabindex="-1">panel</div><script>const panel = document.getElementById("panel"); let tabs = 0; document.addEventListener("keydown", (event) => { if (event.key !== "Tab") return; tabs += 1; if (tabs !== 2) return; event.preventDefault(); panel.focus(); });</script></body></html>';
/** A page that changes its own url in the same document, which is not a navigation. */
const SAME_DOCUMENT =
  '<!doctype html><html><head><style>button:focus-visible { outline: 3px solid #000; }</style></head><body><button id="one">one</button><button id="two">two</button><script>const two = document.getElementById("two"); two.addEventListener("focus", () => { location.hash = "two"; history.pushState({}, "", "#pushed"); });</script></body></html>';
/** A page that replaces the adopted sheet list during the walk. */
const SHEET_SWAP =
  '<!doctype html><html><head><style>input { outline: none; }</style></head><body><input id="field"><input id="second"><script>let tabs = 0; document.addEventListener("keydown", (event) => { if (event.key !== "Tab") return; tabs += 1; if (tabs !== 2) return; document.adoptedStyleSheets = [...document.adoptedStyleSheets, new CSSStyleSheet()]; });</script></body></html>';
/** Rings on a checkbox and a range, which never show a caret: the caret check must not block them. */
const NO_CARET_FIELDS =
  '<!doctype html><html><head><style>input:focus-visible { outline: 3px solid #000; }</style></head><body><input id="check" type="checkbox"><input id="range" type="range"><select id="pick"><option>one</option></select></body></html>';
/** A closed delegating root inside an open root: the host activeElement names is the open one. */
/** An open shadow root holding a ringless input that pins its own caret: the sheet must reach the root. */
const SHADOW_PINNED =
  '<!doctype html><html><head><style>input { outline: none; }</style></head><body><div id="host"></div><script>const root = document.getElementById("host").attachShadow({ mode: "open" }); const inner = document.createElement("input"); inner.id = "t"; inner.style.caretColor = "red"; root.append(inner); const style = document.createElement("style"); style.textContent = "input { outline: none; }"; root.append(style);</script></body></html>';
/** Scrollers Chromium tabs to: a ringed box that must pass, and a ringless code block that must refuse. */
const SCROLL_PIN =
  '<!doctype html><html><head><style>#box { overflow: auto; height: 60px; width: 200px; } #box:focus-visible { outline: 3px solid #000; } #code { display: block; overflow: auto; height: 60px; width: 200px; outline: none; }</style></head><body><div id="box" tabindex="0"><div style="height: 400px">tall</div></div><pre id="code"><code>one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen</code></pre></body></html>';
const CLOSED_IN_OPEN =
  '<!doctype html><html><head><style>input { outline: none; }</style></head><body><div id="outer"></div><script>const outer = document.getElementById("outer").attachShadow({ mode: "open" }); const field = document.createElement("x-f"); field.id = "field"; field.tabIndex = 0; outer.append(field); const closed = field.attachShadow({ mode: "closed", delegatesFocus: true }); const inner = document.createElement("input"); inner.id = "inner"; closed.append(inner); document.addEventListener("keydown", (event) => { if (event.key !== "Tab") return; event.preventDefault(); inner.focus(); });</script></body></html>';
/** Scrollers Chromium focuses at tabIndex -1: a ringed scroll box, a ringless code block, an overflow table wrapper. */
const SCROLLERS =
  '<!doctype html><html><head><style>#box { overflow: auto; height: 60px; width: 200px; } #box:focus-visible { outline: 3px solid #000; } pre { overflow: auto; height: 60px; outline: none; } td { width: 400px; } .wrap { overflow: auto; width: 200px; outline: none; }</style></head><body><div id="box" tabindex="0"><div style="height: 400px">tall</div></div><pre id="code"><code>one two three four five six seven eight nine ten eleven twelve thirteen</code></pre><div class="wrap" tabindex="0"><table><tr><td>wide</td></tr></table></div></body></html>';
const CLONED =
  '<!doctype html><html><head><style>#o1:focus-visible, #o2:focus-visible { outline: 3px solid #000; }</style></head><body><button id="o1">one</button><button id="o2">two</button><script>const o1 = document.getElementById("o1"); const o2 = document.getElementById("o2"); o2.addEventListener("focus", () => { const again = o1.cloneNode(true); o1.replaceWith(again); });</script></body></html>';
/** A page whose policy allows no stylesheet at all: a ring comes from its own inline style, and the caret is still clear. */
const CSP_PAGE = (ringed: boolean): string =>
  '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="style-src \'self\'"></head><body><button id="go" onfocus=\'' +
  (ringed ? 'this.style.outline = "3px solid #000"' : 'this.style.outline = "none"') +
  "'>go</button></body></html>";
/** A control that leaves the page the moment it takes focus: the walk cannot measure it, and says so. */
const NAVIGATES =
  '<!doctype html><html><head><style>button:focus-visible { outline: 3px solid #000; }</style></head><body><a id="first" href="#first">first</a><button id="away" onfocus="location.href = \'/never\'">away</button></body></html>';
/** A tab order that cannot leave its second element: focus is pulled straight back, a trap. */
const TRAPPED =
  '<!doctype html><html><head><style>button:focus { outline: 3px solid #000; }</style></head><body><button id="first">first</button><button id="held">held</button><script>const held = document.getElementById("held"); held.addEventListener("blur", () => held.focus());</script></body></html>';
/** A looping CSS animation that ignores the reduce query: the first thing W-43 refuses. */
const CSS_LOOP =
  '<!doctype html><html><head><style>@keyframes slide { from { width: 40px; } to { width: 200px; } } .mover { height: 24px; background: #222; animation: slide 400ms infinite alternate linear; }</style></head><body><div class="mover"></div></body></html>';
/** A requestAnimationFrame loop that paints: the width follows the frame count, so the cell changes. */
const RAF_PAINT =
  '<!doctype html><html><head><style>.grow { height: 24px; background: #333; }</style></head><body><div class="grow" style="width: 40px"></div><script>const grow = document.querySelector(".grow"); let n = 0; const step = () => { n = (n + 7) % 200; grow.style.width = (40 + n) + "px"; requestAnimationFrame(step); }; requestAnimationFrame(step);</script></body></html>';
/** A canvas painted once and left alone: painted and still, which passes. */
const CANVAS_STILL =
  '<!doctype html><html><body><canvas id="still" width="200" height="120"></canvas><script>const c = document.getElementById("still"); const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, 200, 120); g.fillStyle = "#000"; g.fillRect(20, 20, 100, 60);</script></body></html>';
/** A canvas whose loop repaints a moving block: it changes across the window, which W-43 refuses. */
const CANVAS_CHANGES =
  '<!doctype html><html><body><canvas id="moving" width="200" height="120"></canvas><script>const c = document.getElementById("moving"); const g = c.getContext("2d"); let n = 0; const step = () => { g.fillStyle = "#fff"; g.fillRect(0, 0, 200, 120); g.fillStyle = "#000"; g.fillRect((n * 9) % 160, 20, 40, 60); n += 1; requestAnimationFrame(step); }; requestAnimationFrame(step);</script></body></html>';
/** A canvas whose loop runs while it paints only its clear colour: a frame loop over a flat region never painted. */
const CANVAS_FLAT =
  '<!doctype html><html><body><canvas id="flat" width="200" height="120"></canvas><script>const c = document.getElementById("flat"); const g = c.getContext("2d"); const step = () => { g.clearRect(0, 0, 200, 120); requestAnimationFrame(step); }; requestAnimationFrame(step);</script></body></html>';
/** A page whose only motion is invisible to a two-frame window: a timer that steps a width, a shadow-root animation, and SMIL. */
const TIMED =
  '<!doctype html><html><head><style>.step { height: 20px; background: #333; width: 40px; }</style></head><body><div class="step" id="step"></div><script>let width = 40; setInterval(() => { width = width === 40 ? 200 : 40; document.getElementById("step").style.width = width + "px"; }, 500);</script></body></html>';
const SHADOW_ANIM =
  '<!doctype html><html><head></head><body><div id="host"></div><script>const root = document.getElementById("host").attachShadow({ mode: "open" }); const style = document.createElement("style"); style.textContent = "@keyframes grow { from { width: 40px; } to { width: 200px; } } .mover { height: 20px; background: #333; width: 40px; animation: grow 1s linear infinite alternate; }"; const box = document.createElement("div"); box.className = "mover"; root.append(style, box);</script></body></html>';
const SMIL =
  '<!doctype html><html><body><svg width="240" height="40"><rect id="bar" x="0" y="0" width="40" height="30" fill="#333"><animate attributeName="x" values="0;200;0" dur="1s" repeatCount="indefinite"/></rect></svg></body></html>';
/** Nine canvases that all repaint: the ninth is past the cap, so it is named rather than dropped. */
const NINE_CANVASES =
  '<!doctype html><html><body><script>for (let index = 0; index < 9; index += 1) { const canvas = document.createElement("canvas"); canvas.id = `c${index}`; canvas.width = 60; canvas.height = 20; document.body.append(canvas); const g = canvas.getContext("2d"); let tick = 0; setInterval(() => { tick += 1; g.fillStyle = tick % 2 === 0 ? "#333" : "#999"; g.fillRect(0, 0, 60, 20); }, 200); }</script></body></html>';
/** A one-shot animation that finishes inside the window: it ends still, so it moves nothing by the end. */
const ONE_SHOT =
  '<!doctype html><html><head><style>@keyframes once { from { width: 40px; } to { width: 200px; } } .mover { height: 20px; background: #333; } .mover.go { animation: once 1200ms ease-out 1; }</style></head><body><div class="mover" id="once"></div><script>requestAnimationFrame(() => document.getElementById("once").classList.add("go"));</script></body></html>';
/** A webgl canvas that paints and keeps painting: its content box is the fallback painted test. */
const WEBGL_PAINT =
  '<!doctype html><html><body><canvas id="gl" width="60" height="40"></canvas><script>const canvas = document.getElementById("gl"); const g = canvas.getContext("webgl"); let tick = 0; const draw = () => { tick += 1; g.clearColor(0.2, 0.2, 0.2, 1); g.clear(g.COLOR_BUFFER_BIT); g.enable(g.SCISSOR_TEST); g.scissor(0, 0, tick % 2 === 0 ? 20 : 40, 40); g.clearColor(0.9, 0.9, 0.9, 1); g.clear(g.COLOR_BUFFER_BIT); g.disable(g.SCISSOR_TEST); g.drawArrays(g.POINTS, 0, 1); requestAnimationFrame(draw); }; requestAnimationFrame(draw);</script></body></html>';
/** Two movers apart from each other, so one viewport box would name the page instead of both elements. */
const TWO_MOVERS =
  '<!doctype html><html><head><style>@keyframes slide { from { transform: translateX(0); } to { transform: translateX(80px); } } #a, #b { width: 40px; height: 40px; background: #333; animation: slide 1s linear infinite alternate; } #a { margin: 20px; } #b { margin: 20px 300px; }</style></head><body><div id="a"></div><div id="b"></div></body></html>';
/** A page whose canvas paints with webgl, so the adapter read has something to report. */
const WEBGL_ADAPTER =
  '<!doctype html><html><body><canvas id="gl" width="60" height="40"></canvas><script>const c = document.getElementById("gl"); const g = c.getContext("webgl"); const draw = () => { g.clearColor(0.2, 0.3, 0.4, 1); g.clear(g.COLOR_BUFFER_BIT); g.drawArrays(g.POINTS, 0, 1); requestAnimationFrame(draw); }; requestAnimationFrame(draw);</script></body></html>';
/** A still page whose video sits below the fold: nothing moves, so nothing is refused. */
const OFFSCREEN_VIDEO =
  '<!doctype html><html><body><div style="height: 2000px">tall</div><video id="far" width="80" height="60" muted playsinline></video></body></html>';
/** A 2D canvas below the fold that keeps repainting: read by its pixels, never cropped. */
const OFFSCREEN_CANVAS =
  '<!doctype html><html><body><div style="height: 2000px">tall</div><canvas id="far" width="80" height="60"></canvas><script>const c = document.getElementById("far"); const g = c.getContext("2d"); let tick = 0; setInterval(() => { tick += 1; g.fillStyle = tick % 2 === 0 ? "#333" : "#999"; g.fillRect(0, 0, 80, 60); }, 200);</script></body></html>';
/** A canvas whose pixels cannot be read, which must not abort the window. */
const TAINTED =
  '<!doctype html><html><body><canvas id="tainted" width="40" height="20"></canvas><script>const c = document.getElementById("tainted"); const g = c.getContext("2d"); const img = new Image(); img.src = "data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22/%3E"; g.drawImage(img, 0, 0);</script></body></html>';
/** An input that focuses itself on load, with a whole-document watcher counting every mutation. */
const AUTOFOCUS =
  '<!doctype html><html><body><input id="field" autofocus><script>new MutationObserver((records) => { void fetch("/mo-beacon", { method: "POST", body: String(records.length) }); }).observe(document, { attributes: true, childList: true, subtree: true, characterData: true });</script></body></html>';
/** A one-second blink and a carousel that starts long after the window opened: both must refuse. */
const BLINK =
  '<!doctype html><html><body><div id="dot" style="width:40px;height:40px;margin:20px;background:#333"></div><script>let on = true; setInterval(() => { on = !on; document.getElementById("dot").style.background = on ? "#333" : "#eee"; }, 500);</script></body></html>';
const CAROUSEL =
  '<!doctype html><html><head><style>@keyframes slide { from { transform: translateX(0); } to { transform: translateX(200px); } } .card { width: 40px; height: 40px; margin: 20px; background: #333; } .card.go { animation: slide 2.5s linear infinite; }</style></head><body><div class="card" id="card"></div><script>setTimeout(() => document.getElementById("card").classList.add("go"), 1200);</script></body></html>';
/** A rotated square the allowlist covers, and an entry that matches nothing: one ack note, one unmatched note. */
const ROTATED_ALLOWED =
  '<!doctype html><html><head><style>@keyframes turn { from { transform: rotate(0deg); } to { transform: rotate(20deg); } } .loader { width: 40px; height: 40px; margin: 40px; background: #333; animation: turn 1s linear infinite alternate; }</style></head><body><div class="loader"></div></body></html>';
/** A video above the fold that never plays: painting is not its gate, so a still page is a pass. */
const STILL_VIDEO =
  '<!doctype html><html><body><video id="still" width="80" height="60" muted playsinline></video></body></html>';
/** A 2D canvas below the fold that took a context and drew nothing: blank, so it is not evaluated. */
const OFFSCREEN_BLANK_2D =
  '<!doctype html><html><body><div style="height:2000px">tall</div><canvas id="blank" width="60" height="40"></canvas><script>document.getElementById("blank").getContext("2d");</script></body></html>';
/** A webgl canvas with a border that clears every frame and never draws: unpainted, with one colour inside its box. */
const FLAT_BORDERED =
  '<!doctype html><html><body><canvas id="flat" width="60" height="40" style="border:6px solid #c00; display:block"></canvas><script>const c = document.getElementById("flat"); const g = c.getContext("webgl"); const loop = () => { g.clearColor(0.2, 0.2, 0.2, 1); g.clear(g.COLOR_BUFFER_BIT); requestAnimationFrame(loop); }; requestAnimationFrame(loop);</script></body></html>';
/** The same flat canvas under a heading: the page around it is never what names the change. */
const FLAT_UNDER_HEADING =
  '<!doctype html><html><body><h1 style="margin:0">Title</h1><canvas id="flat" width="60" height="40" style="display:block"></canvas><script>const c = document.getElementById("flat"); const g = c.getContext("webgl"); const loop = () => { g.clearColor(0.2, 0.2, 0.2, 1); g.clear(g.COLOR_BUFFER_BIT); requestAnimationFrame(loop); }; requestAnimationFrame(loop);</script></body></html>';
/** A webgl canvas below the fold that draws every frame: read by its draw count. */
const OFFSCREEN_WEBGL =
  '<!doctype html><html><body><div style="height:2000px">tall</div><canvas id="far" width="60" height="40"></canvas><script>const c = document.getElementById("far"); const g = c.getContext("webgl"); const loop = () => { g.clearColor(0.3, 0.3, 0.3, 1); g.clear(g.COLOR_BUFFER_BIT); g.drawArrays(g.POINTS, 0, 1); requestAnimationFrame(loop); }; requestAnimationFrame(loop);</script></body></html>';
/** A 2D canvas below the fold that was never drawn: blank, so it is not evaluated. */
const OFFSCREEN_BLANK =
  '<!doctype html><html><body><div style="height:2000px">tall</div><canvas id="blank" width="60" height="40"></canvas></body></html>';
const MOTION_CELLS: readonly Cell[] = [
  { route: "/css-loop", width: 640, height: 480, reducedMotion: true },
  { route: "/raf-paint", width: 640, height: 480, reducedMotion: true },
  { route: "/canvas-changes", width: 640, height: 480, reducedMotion: true },
  { route: "/canvas-still", width: 640, height: 480, reducedMotion: true },
  { route: "/canvas-flat", width: 640, height: 480, reducedMotion: true },
];
const NO_MOTION: MotionFacts = {
  windowMs: 0,
  animations: [],
  raf: 0,
  pageChanged: false,
  samples: 0,
  regions: [],
  runningAtEnd: false,
  unmatchedAllow: [],
  media: [],
};
/** The motion blocks the rig wrote, read through the guard so a mistyped block fails here first. */
/** One verdict per motion block, each judged on its own cell. */
const verdictsOf = (blocks: readonly MotionFacts[]): readonly string[] =>
  blocks.map(
    (motion) =>
      judgeMotion({
        version: 1,
        cells: [{ route: "/", width: 640, status: 200, agreed: true, reducedMotion: true, motion }],
      }).verdict,
  );
/** The verdicts of an off-screen video and canvas, or empty slots when a window failed before writing a block. */
const offscreenVerdicts = (
  video: MotionFacts | undefined,
  canvas: MotionFacts | undefined,
): readonly (readonly string[])[] => [
  video === undefined ? [] : verdictsOf([video]),
  canvas === undefined ? [] : verdictsOf([canvas]),
];
const motionBlocks = (report: unknown): readonly MotionFacts[] =>
  isMotionReport(report)
    ? report.cells.flatMap((cell) => (cell.motion === undefined ? [] : [cell.motion]))
    : [];
const blockAt = (blocks: readonly MotionFacts[], index: number): MotionFacts =>
  blocks[index] ?? NO_MOTION;
const NO_MEDIA: MotionMedia = {
  selector: "",
  kind: "",
  backend: null,
  adapter: null,
  painted: false,
  changed: false,
  allow: null,
};
/** One watched element, or a blank one when the cell watched none. */
const mediaAt = (blocks: readonly MotionFacts[], index: number): MotionMedia =>
  blockAt(blocks, index).media[0] ?? NO_MEDIA;
/** One cell's block, judged as the reader judges it. */
const judgeBlock = (motion: MotionFacts) =>
  judgeMotion({
    version: 1,
    cells: [{ route: "/", width: 640, status: 200, agreed: true, reducedMotion: true, motion }],
  });
const messageOf = (judged: ReturnType<typeof judgeBlock>): string =>
  judged.verdict === "refuse" ? String(judged.findings[0]?.message) : "";
const noteOf = (judged: ReturnType<typeof judgeBlock>): string =>
  judged.verdict === "pass" ? judged.note : "";
const reasonOf = (judged: ReturnType<typeof judgeBlock>): string =>
  judged.verdict === "not-evaluated" ? judged.reason : "";
/** A note that fails contrast in one scheme only: dark on white, but pale on white under sepia. */
const SCHEMED =
  '<!doctype html><html data-theme="light"><head><style>body { background: #fff; margin: 0; } .note { color: #111; font-size: 16px; } [data-theme="sepia"] .note { color: #bbb; }</style></head><body><p class="note">prices</p></body></html>';
/** A note whose background is a gradient: the trace cannot attribute what lies behind the text. */
const GRADIENT =
  '<!doctype html><html><head><style>body { margin: 0; } .hero { background: linear-gradient(#fff, #eee); } .note { color: #111; font-size: 16px; }</style></head><body><div class="hero"><p class="note">prices</p></div></body></html>';
/** A page under a policy that refuses injected styles, whose text is painted with two declared tokens. */
const CSP_TOKENS =
  '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="style-src \'self\'"><link rel="stylesheet" href="/csp.css"></head><body><p class="note">prices</p></body></html>';
const CSP_TOKENS_CSS =
  ":root { --ink: #111111; --paper: #ffffff; } body { background: var(--paper); margin: 0; } p { color: var(--ink); font-size: 16px; }";
/** Two translucent cards: black at 0.85 over white passes, white at 0.9 over black refuses. */
const TRANSLUCENT =
  '<!doctype html><html><head><style>body { margin: 0; background: #fff; } .ok { background: rgba(0, 0, 0, 0.85); } .bad { background: #000; } .bad .inner { background: rgba(255, 255, 255, 0.9); color: #fff; } p { font-size: 16px; margin: 0; } .ok p { color: #fff; }</style></head><body><div class="ok"><p class="on-dark">prices</p></div><div class="bad"><div class="inner"><p class="on-white">prices</p></div></div></body></html>';
/** A dark button with an outer outline and an input with a painted bottom border: a ring and a UI boundary. */
const RINGS =
  '<!doctype html><html><head><style>body { margin: 0; background: #fff; } button { background: #111; color: #fff; outline: 2px solid #fff; outline-offset: 2px; } input { border: 0; border-bottom: 1px solid #111; font-size: 16px; }</style></head><body><p>prices</p><button>Send</button><input id="field" value="x"></body></html>';

/** A translucent card over a default transparent canvas: white text must refuse near 1.6:1, not 21:1. */
const TRANSPARENT_CARD =
  '<!doctype html><html><head><style>body { margin: 0; } .card { background: rgba(0, 0, 0, 0.2); padding: 8px; } p { color: #fff; font-size: 16px; margin: 0; }</style></head><body><div class="card"><p>prices</p></div></body></html>';
/** Wide-gamut text over a translucent stack: composited rgb channels stay within sRGB. */
const WIDE_GAMUT_OVERLAY =
  '<!doctype html><html><head><style>body { margin: 0; } .card { background: rgba(0, 0, 0, 0.2); padding: 8px; } .note { color: oklch(0.95 0.35 145); font-size: 16px; margin: 0; }</style></head><body><div class="card"><p class="note">prices</p></div></body></html>';
/** One control whose text, border and focus ring each carry their own token attribution. */
const TOKEN_BUTTON =
  '<!doctype html><html><head><style>:root { --fg: #111111; --ring: #cccccc; } body { margin: 0; background: #fff; } #btn { color: var(--fg); border: 2px solid #ccc; background: transparent; font-size: 16px; } #btn:focus-visible { outline: 3px solid var(--ring); outline-offset: 2px; }</style></head><body><button id="btn">Send</button></body></html>';

/** A page whose paint cannot be attributed, beside text that never renders. */
const BLENDED =
  '<!doctype html><html><head><style>body { margin: 0; background: #fff; } .hero { background: #eee; background-blend-mode: multiply; } p { font-size: 16px; } .gone { display: none; }</style></head><body><div class="hero"><p class="note">prices</p></div><p class="gone">hidden prices</p><script>void 0;</script></body></html>';
/** The contrast block of the first cell a report carries, through the reader's own guard. */
function contrastFactsOf(report: unknown): ContrastFacts {
  if (!isContrastReport(report)) throw new Error("the report is not a contrast report");
  const first = report.cells[0];
  if (first?.contrast === undefined) throw new Error("no cell carried a contrast trace");
  return first.contrast;
}
/** The contrast reading of a report the rig wrote, through its own guard. */

/** Every numeric channel in an sRGB string the report carries stays inside the byte range. */
function srgbChannelsInRange(foreground: string): void {
  const channels = foreground.match(/\d+/gu) ?? [];
  channels.forEach((value) => {
    expect(Number(value)).toBeLessThanOrEqual(255);
  });
  expect(foreground).not.toContain("289");
}

function contrastOf(path: string): ReturnType<typeof judgeContrast> {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isContrastReport(parsed)) throw new Error("the report is not a contrast report");
  return judgeContrast(parsed);
}
const FIXED_PAGES: Readonly<Record<string, string>> = {
  "/schemed": SCHEMED,
  "/csp-tokens": CSP_TOKENS,
  "/translucent": TRANSLUCENT,
  "/rings": RINGS,
  "/blended": BLENDED,
  "/transparent-card": TRANSPARENT_CARD,
  "/wide-gamut-overlay": WIDE_GAMUT_OVERLAY,
  "/token-button": TOKEN_BUTTON,
  "/gradient": GRADIENT,
  "/css-loop": CSS_LOOP,
  "/raf-paint": RAF_PAINT,
  "/canvas-still": CANVAS_STILL,
  "/canvas-changes": CANVAS_CHANGES,
  "/canvas-flat": CANVAS_FLAT,
  "/timed": TIMED,
  "/shadow-anim": SHADOW_ANIM,
  "/smil": SMIL,
  "/nine-canvases": NINE_CANVASES,
  "/one-shot": ONE_SHOT,
  "/webgl-paint": WEBGL_PAINT,
  "/two-movers": TWO_MOVERS,
  "/autofocus": AUTOFOCUS,
  "/blink": BLINK,
  "/carousel": CAROUSEL,
  "/rotated-allowed": ROTATED_ALLOWED,
  "/flat-bordered": FLAT_BORDERED,
  "/flat-heading": FLAT_UNDER_HEADING,
  "/offscreen-webgl": OFFSCREEN_WEBGL,
  "/offscreen-blank": OFFSCREEN_BLANK,
  "/offscreen-blank-2d": OFFSCREEN_BLANK_2D,
  "/still-video": STILL_VIDEO,
  "/webgl-adapter": WEBGL_ADAPTER,
  "/offscreen-video": OFFSCREEN_VIDEO,
  "/offscreen-canvas": OFFSCREEN_CANVAS,
  "/tainted": TAINTED,
  "/never": movingPage(),
  "/wide": WIDE_PAGE,
  "/table": TABLE_PAGE,
  "/prescript": prescriptPage(),
  "/no-ring": NO_RING,
  "/box-shadow-ring": BOX_SHADOW_RING,
  "/trapped": TRAPPED,
  "/framed": FRAMED,
  "/shadow-framed": SHADOW_FRAMED,
  "/shadow-pair": SHADOW_PAIR,
  "/closed-framed": CLOSED_FRAMED,
  "/unreached-frames": UNREACHED_FRAMES,
  "/to-body": TO_BODY,
  "/list-links": LIST_LINKS,
  "/named-sections": NAMED_SECTIONS,
  "/shadow-twins": SHADOW_TWINS,
  "/shadow-ids": SHADOW_SCOPED_IDS,
  "/deep-twins": DEEP_TWINS,
  "/deep-scoped-ids": DEEP_SCOPED_IDS,
  "/shared-id": SHARED_ID,
  "/quoted-id": QUOTED_ID,
  "/cloned": CLONED,
  "/swapped-on-focus": SWAPPED_ON_FOCUS,
  "/no-ring-editable": NO_RING_EDITABLE,
  "/inline-caret": INLINE_CARET,
  "/no-mutations": NO_MUTATIONS,
  "/input-style-ring": INPUT_STYLE_RING,
  "/shadow-caret": SHADOW_CARET,
  "/caret-rule": CARET_RULE_PIN,
  "/caret-skip": CARET_SKIP_ID,
  "/late-root": LATE_ROOT,
  "/closed-host": CLOSED_HOST,
  "/closed-div": CLOSED_DIV,
  "/closed-field": CLOSED_FIELD,
  "/script-panel": SCRIPT_PANEL,
  "/same-document": SAME_DOCUMENT,
  "/sheet-swap": SHEET_SWAP,
  "/no-caret-fields": NO_CARET_FIELDS,
  "/closed-in-open": CLOSED_IN_OPEN,
  "/shadow-pinned": SHADOW_PINNED,
  "/scroll-pin": SCROLL_PIN,
  "/scrollers": SCROLLERS,
  "/editable-ring": EDITABLE_RING,
  "/style-attribute-ring": STYLE_ATTRIBUTE_RING,
  "/not-style-ring": NOT_STYLE_RING,
  "/csp-ringed": CSP_PAGE(true),
  "/csp-unringed": CSP_PAGE(false),
  "/navigates": NAVIGATES,
};
/** A stylesheet the CSP page loads from its own origin, which `style-src 'self'` allows where an inline tag is not. */
const CSS_ROUTES: Readonly<Record<string, string>> = { "/csp.css": CSP_TOKENS_CSS };
const typeOf = (path: string): string =>
  CSS_ROUTES[path] === undefined ? "text/html; charset=utf-8" : "text/css; charset=utf-8";
function pageFor(path: string, requests: number): string {
  const known = CSS_ROUTES[path] ?? FIXED_PAGES[path];
  if (known !== undefined) return known;
  return path === "/never" ? movingPage() : variadic(path, requests);
}
/** The pages the server makes up: the moving one, the width-per-request one, and the plain box. */
function variadic(path: string, requests: number): string {
  return path === "/flip" ? flipPage(requests) : PAGE('<div class="box"></div>');
}
/** How many mutation records the last served page reported to the beacon. */
let mutationCount = (): number => 0;
function serve(): Promise<string> {
  let requests = 0;
  let mutations = 0;
  const server = createServer((request, response) => {
    requests += 1;
    if (request.url === "/mo-beacon") {
      let body = "";
      request.on("data", (chunk: string) => {
        body += chunk;
      });
      request.on("end", () => {
        mutations += Number(body === "" ? "0" : body);
        response.writeHead(204);
        response.end();
      });
      return;
    }
    response.writeHead(200, { "content-type": typeOf(request.url ?? "/") });
    response.end(pageFor(request.url ?? "/", requests));
  });
  mutationCount = () => mutations;
  servers.push(server);
  const listening = Promise.withResolvers<string>();
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    listening.resolve(`http://127.0.0.1:${String(port)}`);
  });
  return listening.promise;
}
/** A project whose Playwright is the kit's, so the driver loads a browser it has. */
function project(): string {
  const temp = tempProject();
  made.push(temp.cleanup);
  writeFileSync(join(temp.dir, "package.json"), JSON.stringify({ name: "probe", type: "module" }));
  mkdirSync(join(temp.dir, "node_modules", "@playwright"), { recursive: true });
  symlinkSync(
    join(KIT, "node_modules", "@playwright", "test"),
    join(temp.dir, "node_modules", "@playwright", "test"),
  );
  return temp.dir;
}
interface Answer {
  readonly cells: readonly {
    readonly status: number;
    readonly agreed: boolean;
    readonly reason?: string;
  }[];
}
function isAnswer(value: unknown): value is Answer {
  return typeof value === "object" && value !== null && Array.isArray(Reflect.get(value, "cells"));
}
/** A driver answer, read strictly: the shape is the contract the layer also checks. */
function answerOf(text: string): Answer {
  const parsed: unknown = JSON.parse(text);
  if (!isAnswer(parsed)) throw new Error("the driver's answer is not cells");
  return parsed;
}
function contextFor(dir: string, tokens: readonly string[] = []): LayerContext {
  return {
    cwd: dir,
    config: cfg({
      class: "web-app",
      themes: { mechanism: "attribute", name: "data-theme", schemes: ["light"], tokens },
    }),
    base: "origin/main",
    enforce: "hard",
    env: process.env,
    exec: () => Promise.reject(new Error("this test spawns the driver itself")),
    outDir: join(dir, ".web-tops", "out", "build-output"),
    artifacts: new Map(),
    onCleanup: (close) => {
      made.push(() => void close());
    },
  };
}
interface Run {
  readonly report: string;
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}
/** Serves the fixtures, writes the request and spawns the driver asynchronously, so the server keeps answering. */
async function drive(cells: readonly Cell[], tokens: readonly string[] = []): Promise<Run> {
  const origin = await serve();
  const dir = project();
  const context = contextFor(dir, tokens);
  const report = join(context.outDir, "rendered", "report.json");
  const request = writeRequest(context, driverRequest(context, origin, cells, settle, report));
  const result = await realExec(
    process.execPath,
    [join(import.meta.dirname, "drive.mjs"), request],
    {
      cwd: dir,
      env: process.env,
      timeoutMs: 180_000,
    },
  );
  return { report, code: result.code, stdout: result.stdout, stderr: result.stderr };
}
/** The rig's report for a run, read strictly: the cells as the rig wrote them. */
function reportOf(run: Run): FocusReport {
  const parsed: unknown = JSON.parse(readFileSync(run.report, "utf8"));
  if (!isFocusReport(parsed)) throw new Error("the report is not the rig's");
  return parsed;
}
function walkedBlocks(run: Run): readonly FocusFacts[] {
  const parsed: unknown = JSON.parse(readFileSync(run.report, "utf8"));
  if (!isFocusReport(parsed)) throw new Error("the report is not the rig's");
  return parsed.cells.flatMap((cell) => (cell.focus === undefined ? [] : [cell.focus]));
}
/** The block at `index`, or a failure that names the cell the walk did not reach. */
function at(blocks: readonly FocusFacts[], index: number): FocusFacts {
  const found = blocks[index];
  if (found === undefined) throw new Error(`no focus block ${String(index)}`);
  return found;
}
const attribute: CellTheme = { mechanism: "attribute", name: "data-theme", scheme: "dark" };
describe.skipIf(insideStryker)("G1 the render driver", () => {
  it("traces tokens with an adopted sheet under a policy that refuses injected styles, and names them", async () => {
    const run = await drive(
      [{ route: "/csp-tokens", width: 640, height: 480, reducedMotion: false }],
      ["--ink", "--paper"],
    );
    expect(run.code, run.stderr).toBe(0);
    const parsed: unknown = JSON.parse(readFileSync(run.report, "utf8"));
    const block = contrastFactsOf(parsed);
    expect(block.mode).toBe("sentinel");
    const pair = block.pairs.find((one) => one.selector === "p.note");
    expect(pair?.token).toBe("--ink");
    expect(pair?.backgroundToken).toBe("--paper");
    expect(pair?.foreground).toBe("rgb(17, 17, 17)");
    expect(contrastOf(run.report).verdict).toBe("pass");
  }, 240_000);
  it("measures a translucent card over its real background: 0.85 over white passes, 0.9 over black refuses", async () => {
    const run = await drive([
      { route: "/translucent", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const judged = contrastOf(run.report);
    expect(judged.verdict).toBe("refuse");
    const message = judged.verdict === "refuse" ? (judged.findings[0]?.message ?? "") : "";
    expect(message).toContain("p.on-white");
    expect(message).toContain("rgb(230, 230, 230)");
  }, 240_000);
  it("reads an outer focus ring and a painted bottom border as their own pairs", async () => {
    const run = await drive([{ route: "/rings", width: 640, height: 480, reducedMotion: false }]);
    expect(run.code, run.stderr).toBe(0);
    const block = contrastFactsOf(JSON.parse(readFileSync(run.report, "utf8")));
    expect(block.pairs.some((one) => one.kind === "ring" && one.selector === "button")).toBe(true);
    expect(block.pairs.some((one) => one.kind === "ui" && one.selector === "input#field")).toBe(
      true,
    );
  }, 240_000);
  it("is not-evaluated on a blended paint, and never scans text that does not render", async () => {
    const run = await drive([{ route: "/blended", width: 640, height: 480, reducedMotion: false }]);
    expect(run.code, run.stderr).toBe(0);
    const parsed: unknown = JSON.parse(readFileSync(run.report, "utf8"));
    const block = contrastFactsOf(parsed);
    const reasons = block.unattributed.map((one) => one.reason).join(" ");
    expect(reasons).toContain("blend");
    expect(block.pairs.some((one) => one.selector.includes("gone"))).toBe(false);
  }, 240_000);
  it("measures the contrast trace per scheme, refuses the one pair that fails in one of three, and names the mode", async () => {
    const schemes = ["light", "dark", "sepia"];
    const run = await drive(
      schemes.map((scheme) => ({
        route: "/schemed",
        width: 640,
        height: 480,
        reducedMotion: false,
        theme: { mechanism: "attribute" as const, name: "data-theme", scheme },
      })),
    );
    expect(run.code, run.stderr).toBe(0);
    const judged = contrastOf(run.report);
    expect(judged.verdict).toBe("refuse");
    expect(judged.verdict === "refuse" ? judged.mode : "").toBe("render");
    const message = judged.findings[0]?.message ?? "";
    expect(message).toContain("sepia");
    expect(message).toContain("p.note");
  }, 240_000);
  it("is not-evaluated when a text sits on a gradient, naming the place", async () => {
    const run = await drive([
      { route: "/gradient", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const judged = contrastOf(run.report);
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain("gradient");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain("p.note");
  }, 240_000);

  it("refuses white text on a translucent card over a transparent canvas near 1.6:1, not 21:1", async () => {
    const run = await drive([
      { route: "/transparent-card", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const judged = contrastOf(run.report);
    expect(judged.verdict).toBe("refuse");
    const message = judged.verdict === "refuse" ? (judged.findings[0]?.message ?? "") : "";
    expect(message).toMatch(/1\.6/u);
    expect(message).not.toContain("21");
  }, 240_000);
  it("keeps wide-gamut colours over a translucent stack in valid sRGB channels", async () => {
    const run = await drive([
      { route: "/wide-gamut-overlay", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const block = contrastFactsOf(JSON.parse(readFileSync(run.report, "utf8")));
    const pair = block.pairs.find((one) => one.selector === "p.note" && one.kind === "text");
    expect(pair).toBeDefined();
    srgbChannelsInRange(pair?.foreground ?? "");
  }, 240_000);
  it("attributes text, border and focus ring tokens separately on one control", async () => {
    const run = await drive(
      [{ route: "/token-button", width: 640, height: 480, reducedMotion: false }],
      ["--fg", "--ring"],
    );
    expect(run.code, run.stderr).toBe(0);
    const block = contrastFactsOf(JSON.parse(readFileSync(run.report, "utf8")));
    const pairs = block.pairs.filter((one) => one.selector === "button#btn");
    const byKind = (kind: ContrastFacts["pairs"][number]["kind"]) =>
      pairs.find((one) => one.kind === kind);
    expect(byKind("text")?.token).toBe("--fg");
    expect(byKind("ui")?.token).toBeUndefined();
    expect(byKind("ring")?.token).toBe("--ring");
  }, 240_000);

  it("settles a page, refuses one that never stops moving, and catches two renders that differ", async () => {
    const run = await drive([
      { route: "/stable", width: 640, height: 480, reducedMotion: false },
      { route: "/never", width: 640, height: 480, reducedMotion: false },
      { route: "/flip", width: 640, height: 480, reducedMotion: false },
      { route: "/stable", width: 640, height: 480, reducedMotion: true },
    ]);
    expect(run.stderr, run.stderr).toBe("");
    expect(run.code, run.stdout).toBe(0);
    const answer = answerOf(run.stdout);
    expect(answer.cells.map((cell) => cell.agreed)).toEqual([true, false, false, true]);
    expect(answer.cells.map((cell) => cell.reason ?? "")).toEqual([
      "",
      expect.stringContaining("did not settle"),
      expect.stringContaining("disagree"),
      "",
    ]);
    const text = readFileSync(run.report, "utf8");
    const written = answerOf(text);
    expect(written.cells.map((row) => row.status)).toEqual([200, 200, 200, 200]);
    expect(text).toContain('"renders"');
    expect(text).toContain('"fonts": "loaded"');
  }, 180_000);
  it("applies the theme before the page's own script runs, for attribute and class, and media through the context", async () => {
    const run = await drive([
      { route: "/prescript", width: 640, height: 480, reducedMotion: false },
      {
        route: "/prescript",
        width: 640,
        height: 480,
        reducedMotion: false,
        theme: { mechanism: "attribute", name: "data-theme", scheme: "light" },
      },
      {
        route: "/prescript",
        width: 640,
        height: 480,
        reducedMotion: false,
        theme: { mechanism: "attribute", name: "data-theme", scheme: "dark" },
      },
      {
        route: "/prescript",
        width: 640,
        height: 480,
        reducedMotion: false,
        theme: { mechanism: "class", name: "theme", scheme: "light" },
      },
      {
        route: "/prescript",
        width: 640,
        height: 480,
        reducedMotion: false,
        theme: { mechanism: "class", name: "theme", scheme: "dark" },
      },
      {
        route: "/prescript",
        width: 640,
        height: 480,
        reducedMotion: false,
        theme: { mechanism: "media", name: "color-scheme", scheme: "dark" },
      },
    ]);
    expect(run.code, run.stderr).toBe(0);
    expect(answerOf(run.stdout).cells.map((cell) => cell.agreed)).toEqual([
      true,
      true,
      true,
      true,
      true,
      true,
    ]);
    // The report holds two renders a cell, so every second hash is the first render of the next cell.
    const renders = [...readFileSync(run.report, "utf8").matchAll(/"hash": (\d+)/g)].map((match) =>
      Number(match[1]),
    );
    expect(renders).toHaveLength(12);
    const hashes = renders.filter((_hash, index) => index % 2 === 0);
    const baseline = hashes[0];
    expect(baseline).toBeDefined();
    for (const hash of hashes.slice(1)) expect(hash).not.toBe(baseline);
    expect(new Set(hashes).size).toBe(6);
  }, 180_000);
  it("walks the tab order: no indicator fails, a box-shadow-only ring passes, and a trap is not evaluated", async () => {
    const run = await drive([
      { route: "/no-ring", width: 640, height: 480, reducedMotion: false },
      { route: "/box-shadow-ring", width: 640, height: 480, reducedMotion: false },
      { route: "/trapped", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const blocks = walkedBlocks(run);
    const noRing = at(blocks, 0);
    const ring = at(blocks, 1);
    const trapped = at(blocks, 2);
    // The walk reached both tabbables and came back to the start.
    expect(noRing.returned).toBe(true);
    expect(noRing.elements.map((element) => element.selector)).toEqual([
      "a#one",
      "body:nth-of-type(1) > button:nth-of-type(1)",
    ]);
    expect(ring.returned).toBe(true);
    // Nothing changes on focus without an indicator; a box-shadow ring changes a good many pixels.
    expect(noRing.elements.every((element) => element.pixels < FOCUS_DIFF_MIN)).toBe(true);
    expect(ring.elements.every((element) => element.pixels >= FOCUS_DIFF_MIN)).toBe(true);
    // The planted trap ends the walk on the element that holds it, and decides nothing.
    expect(trapped.trap).toBe(true);
    expect(trapped.returned).toBe(false);
    expect(trapped.trapAt).toBe("button#held");
    // The reader's verdict over the same report: refuse, pass, not-evaluated.
    const judged = [noRing, ring, trapped].map((one) =>
      judgeFocus({
        version: 1,
        cells: [{ route: "/", width: 640, status: 200, agreed: true, focus: one }],
      }),
    );
    expect(judged.map((one) => one.verdict)).toEqual(["refuse", "pass", "not-evaluated"]);
    expect(judged[0]?.findings[0]?.message).toContain("a#one shows no visible focus indicator");
  }, 180_000);
  /** Every motion probe, in batches small enough that one child process stays well inside its timeout. */
  const MOTION_BATCHES: readonly (readonly string[])[] = [
    [
      "/timed",
      "/shadow-anim",
      "/smil",
      "/one-shot",
      "/webgl-adapter",
      "/tainted",
      "/nine-canvases",
    ],
    [
      "/offscreen-video",
      "/offscreen-canvas",
      "/blink",
      "/carousel",
      "/rotated-allowed",
      "/still-video",
      "/offscreen-blank-2d",
    ],
    [
      "/flat-bordered",
      "/flat-heading",
      "/offscreen-webgl",
      "/offscreen-blank",
      "/two-movers",
      "/webgl-paint",
    ],
  ];
  let shared:
    Promise<{ readonly report: unknown; readonly blocks: readonly MotionFacts[] }> | undefined;
  /** The runs every motion probe reads from, made on first use: one drive per batch, in batch order. */
  const motionProbes = async (): Promise<{
    readonly report: unknown;
    readonly blocks: readonly MotionFacts[];
  }> => {
    shared ??= (async () => {
      const reports: unknown[] = [];
      for (const routes of MOTION_BATCHES) {
        const cells = routes.map((route) => ({
          route,
          width: 640,
          height: 480,
          reducedMotion: true,
        }));
        const run = await drive(cells);
        expect(run.code, run.stderr).toBe(0);
        reports.push(JSON.parse(readFileSync(run.report, "utf8")));
      }
      const tail = await drive(MOTION_CELLS);
      expect(tail.code, tail.stderr).toBe(0);
      reports.push(JSON.parse(readFileSync(tail.report, "utf8")));
      return { report: reports[0], blocks: reports.flatMap((one) => motionBlocks(one)) };
    })();
    return await shared;
  };
  it("refuses the motion a two-frame window could not see, and passes the one that ends still", async () => {
    const { blocks } = await motionProbes();
    expect(
      verdictsOf([blockAt(blocks, 0), blockAt(blocks, 1), blockAt(blocks, 2), blockAt(blocks, 3)]),
    ).toEqual(["refuse", "refuse", "refuse", "pass"]);
    expect(blockAt(blocks, 0).samples).toBe(11);
  }, 240_000);
  it("records the adapter a webgl canvas was given", async () => {
    const { blocks } = await motionProbes();
    const gl = blockAt(blocks, 4).media[0];
    expect(gl?.backend).toBe("webgl");
    expect(gl?.adapter).not.toBeNull();
  }, 240_000);
  it("does not abort a window when a canvas cannot be read", async () => {
    const { blocks } = await motionProbes();
    expect(blockAt(blocks, 5).motionFailed).toBeUndefined();
  }, 240_000);
  it("names a canvas past the cap, so it is not dropped", async () => {
    const { blocks } = await motionProbes();
    const first = blockAt(blocks, 6);
    const capped = first.media.filter((one) => one.capped === true).map((one) => one.selector);
    expect(capped).toContain("canvas#c8");
    // Eight canvases visibly change, so the verdict is refuse; c8 is named in the block, never dropped.
    expect(verdictsOf([first])).toEqual(["refuse"]);
  }, 240_000);
  it("reads an element the viewport never shows by its own kind", async () => {
    const { blocks } = await motionProbes();
    expect(offscreenVerdicts(blockAt(blocks, 7), blockAt(blocks, 8))).toEqual([
      ["pass"],
      ["refuse"],
    ]);
  }, 240_000);
  it("refuses a blink and a carousel that starts after the window opened", async () => {
    const { blocks } = await motionProbes();
    expect(verdictsOf([blockAt(blocks, 9), blockAt(blocks, 10)])).toEqual(["refuse", "refuse"]);
  }, 240_000);
  it("names a rotating mover by its own element", async () => {
    const { blocks } = await motionProbes();
    const names = blockAt(blocks, 11).regions.map((one) => one.selector);
    expect(names).toContain("div.loader");
    expect(names).not.toContain("body");
  }, 240_000);
  it("leaves an autofocused page with no mutation at all during the window", async () => {
    const run = await drive([
      { route: "/autofocus", width: 640, height: 480, reducedMotion: true },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const report: unknown = JSON.parse(readFileSync(run.report, "utf8"));
    expect(motionBlocks(report)[0]?.motionFailed).toBeUndefined();
    expect(mutationCount()).toBe(0);
  }, 240_000);
  it("passes a still video, and leaves a 2d canvas that took a context and drew nothing unjudged", async () => {
    const { blocks } = await motionProbes();
    expect(verdictsOf([blockAt(blocks, 12), blockAt(blocks, 13)])).toEqual([
      "pass",
      "not-evaluated",
    ]);
  }, 240_000);
  it("never passes a webgl canvas that only clears, with a border or under a heading", async () => {
    const { blocks } = await motionProbes();
    expect(verdictsOf([blockAt(blocks, 14), blockAt(blocks, 15)])).toEqual([
      "not-evaluated",
      "not-evaluated",
    ]);
  }, 240_000);
  it("refuses an off-screen webgl canvas that draws, and leaves a blank 2D one unjudged", async () => {
    const { blocks } = await motionProbes();
    expect(verdictsOf([blockAt(blocks, 16), blockAt(blocks, 17)])).toEqual([
      "refuse",
      "not-evaluated",
    ]);
  }, 240_000);
  it("names two movers by their own elements, not the page", async () => {
    const { blocks } = await motionProbes();
    const names = blockAt(blocks, 18).regions.map((one) => one.selector);
    expect(names).toContain("div#a");
    expect(names).toContain("div#b");
    expect(names).not.toContain("body");
  }, 240_000);
  it("reads a webgl canvas that paints through its content box", async () => {
    const { blocks } = await motionProbes();
    const gl = blockAt(blocks, 19).media[0];
    expect(gl).toMatchObject({ backend: "webgl", painted: true });
  }, 240_000);
  it("watches a 2 s window under reduce: a CSS loop, a rAF paint and a changing canvas refuse, a still canvas passes, a flat one is never painted", async () => {
    const { report, blocks } = await motionProbes();
    expect(isMotionReport(report)).toBe(true);
    const window = blocks.slice(20, 25);
    expect(window.map((one) => judgeBlock(one).verdict)).toEqual([
      "refuse",
      "refuse",
      "refuse",
      "pass",
      "not-evaluated",
    ]);
    const first = blockAt(blocks, 20);
    const second = blockAt(blocks, 21);
    const third = blockAt(blocks, 22);
    const fourth = blockAt(blocks, 23);
    const fifth = blockAt(blocks, 24);
    // The decision is the visible change: a region is named, and the canvas is named with its backend.
    expect(messageOf(judgeBlock(first))).toContain("changes across the last");
    expect(messageOf(judgeBlock(second))).toContain("changes across the last");
    const note = noteOf(judgeBlock(second));
    expect(note === "" || note.includes("requestAnimationFrame")).toBe(true);
    expect(messageOf(judgeBlock(third))).toMatch(/changes across the last|2d/u);
    // Every canvas finding records the backend, and the changing canvas had painted before it moved.
    const changing = mediaAt(blocks, 22);
    expect(changing.backend).toBe("2d");
    expect(changing.painted).toBe(true);
    expect(changing.changed).toBe(true);
    // A still painted canvas changes nothing, and its frame holds more than one colour.
    const still = mediaAt(blocks, 23);
    expect(still.painted).toBe(true);
    expect(still.changed).toBe(false);
    expect(noteOf(judgeBlock(fourth))).toContain("painted, still");
    // The flat canvas ran a loop and painted nothing: never painted, so never a pass.
    expect(mediaAt(blocks, 24).painted).toBe(false);
    expect(reasonOf(judgeBlock(fifth))).toContain("never painted");
  }, 240_000);
  it("is not-evaluated when focus enters a frame: its content is not walked, and the frame is named", async () => {
    const run = await drive([{ route: "/framed", width: 640, height: 480, reducedMotion: false }]);
    expect(run.code, run.stderr).toBe(0);
    const framed = at(walkedBlocks(run), 0);
    expect(framed.frame).toBe("iframe#f");
    expect(framed.returned).toBe(false);
    const judged = judgeFocus({
      version: 1,
      cells: [{ route: "/", width: 640, status: 200, agreed: true, focus: framed }],
    });
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain(
      "focus entered iframe#f; content inside frames is not walked",
    );
  }, 120_000);
  it("resolves focus inside a shadow root: a frame there is named, and two tabbables there are both measured", async () => {
    const framed = await drive([
      { route: "/shadow-framed", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(framed.code, framed.stderr).toBe(0);
    const block = at(walkedBlocks(framed), 0);
    expect(block.frame).toBe("div#host >> iframe#f");
    const judged = judgeFocus({
      version: 1,
      cells: [{ route: "/", width: 640, status: 200, agreed: true, focus: block }],
    });
    // o2 is never walked: the frame ends the walk, so the cell is unjudged, naming the frame.
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain(
      "focus entered div#host >> iframe#f",
    );
    const pair = await drive([
      { route: "/shadow-pair", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(pair.code, pair.stderr).toBe(0);
    const both = at(walkedBlocks(pair), 0);
    expect(both.elements.map((one) => one.selector)).toEqual([
      "div#host >> button#s1",
      "div#host >> button#s2",
    ]);
    expect(both.trap).toBe(false);
  }, 240_000);
  it("is not-evaluated when a closed shadow root hides a frame: focus never comes back, and the host is named", async () => {
    const run = await drive([
      { route: "/closed-framed", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const block = at(walkedBlocks(run), 0);
    expect(block.returned).toBe(false);
    const judged = judgeFocus({
      version: 1,
      cells: [{ route: "/", width: 640, status: 200, agreed: true, focus: block }],
    });
    expect(judged.verdict).toBe("not-evaluated");
    const reason = judged.verdict === "not-evaluated" ? judged.reason : "";
    // Focus went inside a root the walk cannot read, and the host it sat on is named either way.
    expect(reason).toMatch(
      /(refocus did not return to|focus is inside a closed shadow root of) div#host/u,
    );
  }, 120_000);
  it("walks normally past frames no Tab reaches: a hidden one and a tabindex=-1 one", async () => {
    const run = await drive([
      { route: "/unreached-frames", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const block = at(walkedBlocks(run), 0);
    expect(block.frame).toBeUndefined();
    expect(block.returned).toBe(true);
    expect(block.elements.map((one) => one.selector)).toEqual(["a#one", "a#two"]);
    expect(
      judgeFocus({
        version: 1,
        cells: [{ route: "/", width: 640, status: 200, agreed: true, focus: block }],
      }).verdict,
    ).toBe("pass");
  }, 120_000);
  it("is not-evaluated when a control hands focus to the body, naming what it left after", async () => {
    const run = await drive([{ route: "/to-body", width: 640, height: 480, reducedMotion: false }]);
    expect(run.code, run.stderr).toBe(0);
    const block = at(walkedBlocks(run), 0);
    expect(block.orphanedAfter).toBeDefined();
    const judged = judgeFocus({
      version: 1,
      cells: [{ route: "/", width: 640, status: 200, agreed: true, focus: block }],
    });
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain(
      "focus left the tab order after",
    );
  }, 120_000);
  it("refuses a ringless link in a list, naming it by its own place in the document", async () => {
    const run = await drive([
      { route: "/list-links", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const block = at(walkedBlocks(run), 0);
    expect(block.returned).toBe(true);
    const names = block.elements.map((one) => one.selector);
    expect(new Set(names).size).toBe(names.length);
    const judged = judgeFocus({
      version: 1,
      cells: [{ route: "/", width: 640, status: 200, agreed: true, focus: block }],
    });
    expect(judged.verdict).toBe("refuse");
    expect(judged.findings[0]?.message).toContain("li:nth-of-type(2) > a:nth-of-type(1)");
  }, 120_000);
  it("names the named ancestor, so two sections' buttons never collide", async () => {
    const run = await drive([
      { route: "/named-sections", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const block = at(walkedBlocks(run), 0);
    const names = block.elements.map((one) => one.selector);
    expect(names).toEqual([
      "section#a > button:nth-of-type(1)",
      "section#b > button:nth-of-type(1)",
    ]);
    const judged = judgeFocus({
      version: 1,
      cells: [{ route: "/", width: 640, status: 200, agreed: true, focus: block }],
    });
    expect(judged.verdict).toBe("refuse");
    expect(judged.findings[0]?.message).toContain("section#b > button:nth-of-type(1)");
  }, 120_000);
  it("names a shadow child through its host, so two components' buttons never collide", async () => {
    const run = await drive([
      { route: "/shadow-twins", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const block = at(walkedBlocks(run), 0);
    expect(block.elements.map((one) => one.selector)).toEqual([
      "div#h1 >> button:nth-of-type(1)",
      "div#h2 >> button:nth-of-type(1)",
    ]);
    const judged = judgeFocus({
      version: 1,
      cells: [{ route: "/", width: 640, status: 200, agreed: true, focus: block }],
    });
    expect(judged.verdict).toBe("refuse");
    expect(judged.findings[0]?.message).toContain("div#h2 >> button:nth-of-type(1)");
  }, 120_000);
  it("falls back from a shadow-scoped id, so two components' #close buttons never collide", async () => {
    const run = await drive([
      { route: "/shadow-ids", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const block = at(walkedBlocks(run), 0);
    expect(block.elements.map((one) => one.selector)).toEqual([
      "div#h1 >> button#close",
      "div#h2 >> button#close",
    ]);
    const judged = judgeFocus({
      version: 1,
      cells: [{ route: "/", width: 640, status: 200, agreed: true, focus: block }],
    });
    expect(judged.verdict).toBe("refuse");
    expect(judged.findings[0]?.message).toContain("div#h2 >> button#close");
  }, 120_000);
  it("prefixes the host at any depth, so deep shadow twins never collide", async () => {
    const run = await drive([
      { route: "/deep-twins", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const block = at(walkedBlocks(run), 0);
    expect(block.elements.map((one) => one.selector)).toEqual([
      "div#h1 >> div:nth-of-type(1) > button:nth-of-type(1)",
      "div#h2 >> div:nth-of-type(1) > button:nth-of-type(1)",
    ]);
    const judged = judgeFocus({
      version: 1,
      cells: [{ route: "/", width: 640, status: 200, agreed: true, focus: block }],
    });
    expect(judged.verdict).toBe("refuse");
    expect(judged.findings[0]?.message).toContain(
      "div#h2 >> div:nth-of-type(1) > button:nth-of-type(1)",
    );
  }, 120_000);
  it("prefixes the host at any depth for a shadow-scoped id too", async () => {
    const run = await drive([
      { route: "/deep-scoped-ids", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const block = at(walkedBlocks(run), 0);
    expect(block.elements.map((one) => one.selector)).toEqual([
      "div#h1 >> button#close",
      "div#h2 >> button#close",
    ]);
  }, 120_000);
  it("falls back from an id that is not unique in its root, so neither twin prints it", async () => {
    const run = await drive([
      { route: "/shared-id", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const block = at(walkedBlocks(run), 0);
    const names = block.elements.map((one) => one.selector);
    expect(names.some((one) => one.includes("#dup"))).toBe(false);
    expect(new Set(names).size).toBe(names.length);
  }, 120_000);
  it("walks a route whose id holds a double quote, and names it without throwing", async () => {
    const run = await drive([
      { route: "/quoted-id", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const block = at(walkedBlocks(run), 0);
    expect(block.walkFailed).toBeUndefined();
    expect(block.elements.length).toBeGreaterThanOrEqual(2);
  }, 120_000);
  it("renders and walks a page whose policy refuses every stylesheet", async () => {
    const run = await drive([
      { route: "/csp-ringed", width: 640, height: 480, reducedMotion: false },
      { route: "/csp-unringed", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const cells = reportOf(run).cells.filter((cell) => cell.route.startsWith("/csp-"));
    expect(cells.map((cell) => [cell.route, cell.status, cell.agreed])).toEqual([
      ["/csp-ringed", 200, true],
      ["/csp-unringed", 200, true],
    ]);
    expect(cells.filter((cell) => cell.focus !== undefined).map((cell) => cell.route)).toEqual([
      "/csp-ringed",
      "/csp-unringed",
    ]);
    expect(judgeFocus({ version: 1, cells }).verdict).toBe("refuse");
  }, 120_000);
  it("ends the walk with its own error when the page leaves under it, and judges nothing on it", async () => {
    const run = await drive([
      { route: "/navigates", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const cell = reportOf(run).cells[0];
    if (cell === undefined) throw new Error("the rig wrote no cell");
    expect(cell.status).toBe(200);
    expect(cell.agreed).toBe(true);
    expect(cell.focus?.walkFailed).toContain("the page navigated during the walk");
    const judged = judgeFocus({ version: 1, cells: [cell] });
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain("focus walk failed");
  }, 120_000);
  it("refuses a ringless input and a ringless editable, so a caret shown is never a pass", async () => {
    const run = await drive([
      { route: "/no-ring-editable", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const judged = judgeFocus({ version: 1, cells: reportOf(run).cells });
    expect(judged.verdict).toBe("refuse");
    const said =
      judged.verdict === "refuse" ? judged.findings.map((one) => one.message).join("\n") : "";
    expect(said).toContain("input#field");
    expect(said).toContain("div#ed");
  }, 120_000);
  it("refuses a ringless shadow input that pins its own caret, because the sheet reaches the root", async () => {
    const run = await drive([
      { route: "/shadow-pinned", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const judged = judgeFocus({ version: 1, cells: reportOf(run).cells });
    expect(judged.verdict).toBe("refuse");
    const said =
      judged.verdict === "refuse" ? judged.findings.map((one) => one.message).join("\n") : "";
    expect(said).toContain("div#host >> input#t");
  }, 120_000);
  it("measures a scroller: the ringed box passes, the ringless code block refuses", async () => {
    const run = await drive([
      { route: "/scroll-pin", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const block = at(walkedBlocks(run), 0);
    expect(block.orphanedAfter).toBeUndefined();
    expect(block.elements.map((one) => one.selector)).toContain("div#box");
    const judged = judgeFocus({ version: 1, cells: reportOf(run).cells });
    expect(judged.verdict).toBe("refuse");
    const said =
      judged.verdict === "refuse" ? judged.findings.map((one) => one.message).join("\n") : "";
    expect(said).toContain("pre#code");
    expect(said).not.toContain("div#box");
  }, 120_000);
  it("sees a closed root nested inside an open one, where activeElement names the open host", async () => {
    const run = await drive([
      { route: "/closed-in-open", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const cell = reportOf(run).cells[0];
    expect(cell?.focus?.closedShadow).toBe("div#outer >> x-f#field");
  }, 120_000);
  it("judges a scroller reached at a negative tabindex by its ring, instead of ending the walk", async () => {
    const run = await drive([
      { route: "/scrollers", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const block = at(walkedBlocks(run), 0);
    expect(block.orphanedAfter).toBeUndefined();
    const judged = judgeFocus({ version: 1, cells: reportOf(run).cells });
    expect(judged.verdict).toBe("refuse");
    const said =
      judged.verdict === "refuse" ? judged.findings.map((one) => one.message).join("\n") : "";
    // The wrapper is reached at a negative tabindex and judged by its ring; the ringless one is refused.
    expect(said).toContain("div:nth-of-type(2)");
    expect(said).not.toContain("div#box");
  }, 120_000);
  it("is not-evaluated when a focusable host holds a closed delegating root, whatever its tabindex", async () => {
    const run = await drive([
      { route: "/closed-div", width: 640, height: 480, reducedMotion: false },
      { route: "/closed-field", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const cells = reportOf(run).cells;
    expect(cells.map((cell) => cell.focus?.closedShadow)).toEqual(["div#field", "my-field#field"]);
    const judged = judgeFocus({ version: 1, cells });
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain(
      "focus is inside a closed shadow root of",
    );
  }, 120_000);
  it("calls script focus outside the tab order what it is", async () => {
    const run = await drive([
      { route: "/script-panel", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const cell = reportOf(run).cells[0];
    if (cell === undefined) throw new Error("the rig wrote no cell");
    expect(cell.focus?.orphanedAfter).toBe("div#panel");
    const judged = judgeFocus({ version: 1, cells: [cell] });
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain(
      "focus left the tab order after div#panel",
    );
  }, 120_000);
  it("keeps walking when the page changes its url in the same document", async () => {
    const run = await drive([
      { route: "/same-document", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const block = at(walkedBlocks(run), 0);
    expect(block.walkFailed).toBeUndefined();
    expect(block.returned).toBe(true);
  }, 120_000);
  it("names the caret, not the sheet, when a page replaces the adopted lists under the walk", async () => {
    const run = await drive([
      { route: "/sheet-swap", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const cell = reportOf(run).cells[0];
    expect(cell?.focus?.walkFailed).toMatch(/the caret could not be hidden/u);
  }, 120_000);
  it("does not treat a checkbox, a range or a select as a field that shows a caret", async () => {
    const run = await drive([
      { route: "/no-caret-fields", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const block = at(walkedBlocks(run), 0);
    expect(block.caretBlocked).toBeUndefined();
  }, 120_000);
  it("leaves an element that pins its own caret !important unjudged, and judges the rest", async () => {
    const run = await drive([
      { route: "/inline-caret", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const cells = reportOf(run).cells;
    const judged = judgeFocus({ version: 1, cells });
    expect(judged.verdict).toBe("not-evaluated");
    const said = judged.verdict === "not-evaluated" ? judged.reason : "";
    expect(said).toContain("the caret could not be hidden on input#pin");
  }, 120_000);
  it("never passes a caret it could not hide: a page rule, a late root, or an id the sheet skips", async () => {
    const run = await drive([
      { route: "/shadow-caret", width: 640, height: 480, reducedMotion: false },
      { route: "/caret-skip", width: 640, height: 480, reducedMotion: false },
      { route: "/late-root", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const cells = reportOf(run).cells;
    const judged = judgeFocus({ version: 1, cells });
    expect(judged.verdict).not.toBe("pass");
    const said =
      judged.verdict === "refuse" ? judged.findings.map((one) => one.message).join("\n") : "";
    expect(said).not.toContain("input#inside");
    expect(said).not.toContain("input#wt-z1");
  }, 120_000);
  it("refuses a page-pinned input whose caret the sheet still hides", async () => {
    const run = await drive([
      { route: "/caret-rule", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const judged = judgeFocus({ version: 1, cells: reportOf(run).cells });
    expect(judged.verdict).toBe("refuse");
    const said =
      judged.verdict === "refuse" ? judged.findings.map((one) => one.message).join("\n") : "";
    expect(said).toContain("input#t");
  }, 120_000);
  it("is not-evaluated when focus sits inside a closed root it cannot read", async () => {
    const run = await drive([
      { route: "/closed-host", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const cell = reportOf(run).cells[0];
    if (cell === undefined) throw new Error("the rig wrote no cell");
    expect(cell.focus?.closedShadow).toBeDefined();
    const judged = judgeFocus({ version: 1, cells: [cell] });
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain(
      "focus is inside a closed shadow root of",
    );
  }, 120_000);
  it("changes nothing the page can see: a watch over the walked zone records no mutation", async () => {
    const run = await drive([
      { route: "/no-mutations", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const judged = judgeFocus({ version: 1, cells: reportOf(run).cells });
    const said =
      judged.verdict === "refuse" ? judged.findings.map((one) => one.message).join("\n") : "";
    // The zone's controls have no ring and are refused; the keeper keeps its ring, so nothing in the zone moved.
    expect(said).toContain("input#one");
    expect(said).toContain("textarea#two");
    expect(said).toContain("div#three");
    expect(said).not.toContain("button#keeper");
  }, 120_000);
  it("judges an input and an editable by their own style and editability, not by anything the walk wrote", async () => {
    const run = await drive([
      { route: "/input-style-ring", width: 640, height: 480, reducedMotion: false },
      { route: "/editable-ring", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const judged = judgeFocus({ version: 1, cells: reportOf(run).cells });
    expect(judged.verdict).not.toBe("refuse");
  }, 120_000);
  it("refuses a ringless control whose name a later stop carries, so a repeated name buys no pass", async () => {
    const run = await drive([
      { route: "/swapped-on-focus", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const cells = reportOf(run).cells;
    const judged = judgeFocus({ version: 1, cells });
    expect(judged.verdict).toBe("refuse");
    expect(
      judged.verdict === "refuse" ? judged.findings.map((one) => one.message).join("\n") : "",
    ).toContain("button");
  }, 120_000);
  it("judges a ring that hangs on a style attribute by the page's own attributes", async () => {
    const run = await drive([
      { route: "/style-attribute-ring", width: 640, height: 480, reducedMotion: false },
      { route: "/not-style-ring", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const cells = reportOf(run).cells;
    const judged = judgeFocus({ version: 1, cells });
    // The plain control has no style attribute, so it shows no ring and must be refused; the walk added none.
    expect(judged.verdict).toBe("refuse");
    expect(
      judged.verdict === "refuse" ? judged.findings.map((one) => one.message).join("\n") : "",
    ).toContain("button#plain");
    expect(
      judged.verdict === "refuse" ? judged.findings.map((one) => one.message).join("\n") : "",
    ).not.toContain("button#bare");
  }, 120_000);
  it("judges a walk by identity: a clone that repeats the name is a different element", async () => {
    const run = await drive([{ route: "/cloned", width: 640, height: 480, reducedMotion: false }]);
    expect(run.code, run.stderr).toBe(0);
    const block = at(walkedBlocks(run), 0);
    // The clone takes o1's place when o2 takes focus, so the name comes back and the node does not: no return.
    expect(block.returned).toBe(false);
    const judged = judgeFocus({
      version: 1,
      cells: [{ route: "/", width: 640, status: 200, agreed: true, focus: block }],
    });
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain("did not return");
  }, 120_000);
  it("applies an attribute theme before the page loads, so its layout differs from the same page without one", async () => {
    const run = await drive([
      { route: "/stable", width: 640, height: 480, reducedMotion: false },
      {
        route: "/stable",
        width: 640,
        height: 480,
        reducedMotion: false,
        theme: attribute,
      },
    ]);
    expect(run.code, run.stderr).toBe(0);
    expect(answerOf(readFileSync(run.report, "utf8")).cells.map((row) => row.agreed)).toEqual([
      true,
      true,
    ]);
    const text = readFileSync(run.report, "utf8");
    const hashes = [...text.matchAll(/"hash": (\d+)/g)].map((match) => match[1]);
    expect(new Set(hashes).size).toBe(2);
    expect(hashes[0]).toBe(hashes[1]);
    expect(hashes[0]).not.toBe(hashes[2]);
  }, 180_000);
});
