import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { realExec } from "../../gate/exec.ts";
import { cfg, tempProject } from "../../gate/testkit.ts";
import type { LayerContext } from "../../gate/types.ts";
import type { EssentialMotion } from "../../config/types.ts";
import { judgeMotion } from "../motion/judge.ts";
import { isReport } from "../motion/report.ts";
import type { MotionCell } from "../motion/types.ts";
import { driverRequest, writeRequest } from "./request.ts";

/**
 * W-43 over what no screenshot has to see (WEB_TOPS.md section 7): one planted page for each way a pixel can change,
 * driven by the real rig in Chromium. A moving plant must show its own signal and never pass; a control must pass.
 */

const KIT = resolve(import.meta.dirname, "../../..");
/** A browser run proves the rig; it kills no mutant a stand-in does and is too slow to repeat (R112). */
const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;
const scopeCoverage = process.env["WEBTOPS_SCOPE_COVERAGE"] !== undefined;
const made: (() => void)[] = [];
const servers: Server[] = [];
afterEach(() => {
  for (const cleanup of made.splice(0)) cleanup();
});
afterAll(() => {
  for (const server of servers.splice(0)) server.close();
});

// Two-frame and one-frame images, 8 by 8, red then blue, from real encoders.
const IMAGES = {
  gifMoving:
    "R0lGODlhCAAIAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAACAAIAAAIDwABCBxIsKDBgwgTKkwYEAAh+QQBCgABACwAAAAACAAIAIEAAP8AAAAAAAAAAAAIDwABCBxIsKDBgwgTKkwYEAA7",
  gifStill: "R0lGODdhCAAIAIEAAP8AAAAAAAAAAAAAACwAAAAACAAIAAAIDwABCBxIsKDBgwgTKkwYEAA7",
  pngMoving:
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAAIAAAACAAAAAAAAAAAAAEACgAA8k66YgAAABJJREFUeJxj/M+AHTDhEB+kEgDNQQEP6EHibwAAABpmY1RMAAAAAQAAAAgAAAAIAAAAAAAAAAAAAQAKAABpPVC2AAAAGGZkQVQAAAACeJxjZGD4z4ANMGEVHbQSAMtDAQ+LnnysAAAAAElFTkSuQmCC",
  pngStill:
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP8z4AdMOEQH6QSAM1BAQ/oQeJvAAAAAElFTkSuQmCC",
  webpMoving:
    "UklGRoQAAABXRUJQVlA4WAoAAAACAAAABwAABwAAQU5JTQYAAAAAAAAAAABBTk1GKAAAAAAAAAAAAAcAAAcAAGQAAAJWUDhMDwAAAC8HwAEABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAAAcAAAcAAGQAAABWUDhMDwAAAC8HwAEABxDR//4HIqL/AQA=",
  webpStill: "UklGRhwAAABXRUJQVlA4TA8AAAAvB8ABAAcQ/Y/+ByKi/wEA",
  avifMoving:
    "AAAALGZ0eXBhdmlzAAAAAGF2aWZhdmlzbXNmMWlzbzhtaWYxbWlhZk1BMUIAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAPlAAAAJwAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAACAAAAAgAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAACxm1vb3YAAAB4bXZoZAEAAAAAAAAA5zoibQAAAADnOiJtAAAD6P//////////AAEAAAEAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAJGdHJhawAAAGh0a2hkAQAAAQAAAADnOiJtAAAAAOc6Im0AAAABAAAAAP//////////AAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAIAAAACAAAAAAALGVkdHMAAAAkZWxzdAEAAAEAAAABAAAAAAAAAMgAAAAAAAAAAAABAAAAAAGqbWRpYQAAACxtZGhkAQAAAAAAAADnOiJtAAAAAOc6Im0AAAPoAAAAAAAAAMhVxAAAAAAAIWhkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAAAAAAABVW1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAARVzdGJsAAAAlXN0c2QAAAAAAAAAAQAAAIVhdjAxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAgACABIAAAASAAAAAAAAAABCkFPTSBDb2RpbmcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQAGgAAAABBjY3N0AAAAAHwAAAAAAAAYc3R0cwAAAAAAAAABAAAAAgAAAGQAAAAcc3RzYwAAAAAAAAABAAAAAQAAAAIAAAABAAAAHHN0c3oAAAAAAAAAAAAAAAIAAAAnAAAAIAAAABRzdGNvAAAAAAAAAAEAAAPlAAAAFHN0c3MAAAAAAAAAAQAAAAEAAABPbWRhdBIACgwAAAABF+bXzICGg0IyFRAAoAAAAkAAAEZp7e7s1VRRxDbYuBIAMhwwA8CAAABGoAAAAkAAAIAAHuX9dDxrfRBeYbQB",
  avifStill:
    "AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAAKgAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAACAAAAAgAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAAMm1kYXQSAAoIGAi/aICGg0IyHBTHh4ZlAgggnlAAAABIWtlc1jIgMQsbXgqRN4A=",
};

const page = (body: string, head = ""): string =>
  `<!doctype html><html><head><meta charset="utf-8">${head}</head><body style="margin:20px">${body}</body></html>`;
const script = (code: string): string => `<script>${code}</script>`;
/** Calls `paint(on)` forever, `on` flipping every `every` animation frames. */
const every = (frames: number, paint: string): string =>
  script(
    `let n = 0; const loop = () => { const on = Math.floor(n / ${String(frames)}) % 2; n += 1; ${paint}; requestAnimationFrame(loop); }; loop();`,
  );
const BOX = '<div id="box" style="width:80px;height:40px;background:#222"></div>';
const toggled = (frames: number): string =>
  page(BOX + every(frames, 'document.getElementById("box").style.width = on ? "200px" : "80px"'));
const CANVAS = '<canvas id="loop" width="120" height="80"></canvas>';
const D2 = 'const c = document.getElementById("loop").getContext("2d")';
const draw2d = (fill: string): string =>
  `c.fillStyle = "#fff"; c.fillRect(0, 0, 120, 80); c.fillStyle = ${fill}; c.fillRect(10, 10, 60, 40)`;
const GL = 'const g = document.getElementById("loop").getContext("webgl2")';
/** Two scissored clears: two colours, and no draw call at all. */
const clearOnly = (green: string): string =>
  `g.disable(g.SCISSOR_TEST); g.clearColor(0, 0, 1, 1); g.clear(g.COLOR_BUFFER_BIT); g.enable(g.SCISSOR_TEST); g.scissor(10, 10, 60, 40); g.clearColor(1, ${green}, 0, 1); g.clear(g.COLOR_BUFFER_BIT)`;
const canvasPage = (setup: string, frames: number, paint: string): string =>
  page(CANVAS + script(setup) + every(frames, paint));
const once = (setup: string, paint: string): string =>
  page(CANVAS + script(`${setup}; const on = 0; ${paint};`));

const BLINK_CSS = (period: string): string =>
  `<style>@keyframes blink { from { background: #222 } 50% { background: #c00 } to { background: #222 } } #box { animation: blink ${period} steps(1) infinite }</style>`;
const timer = (halfPeriod: number): string =>
  page(
    BOX +
      script(
        `let on = false; setInterval(() => { on = !on; document.getElementById("box").style.width = on ? "200px" : "80px"; }, ${String(halfPeriod)});`,
      ),
  );
const smil = (extra: string): string =>
  page(
    `<svg width="200" height="40"><rect width="40" height="30" fill="#222"><animate attributeName="x" values="0;100" calcMode="discrete" ${extra}/></rect></svg>`,
  );
const image = (kind: keyof typeof IMAGES): string => {
  const type = kind.replace(/Moving|Still/u, "");
  return page(
    `<img id="pic" width="40" height="40" src="data:image/${type};base64,${IMAGES[kind]}">`,
  );
};
/** A data attribute rewritten forever on a box no rule in `head` ever matches. */
const ticking = (head: string, extra = ""): string =>
  page(
    BOX +
      extra +
      script(
        'let n = 0; setInterval(() => { n += 1; document.getElementById("box").setAttribute("data-tick", String(n)); }, 40);',
      ),
    head,
  );

/**
 * Runs `code` at the window's first sample: `state.counts` is read once per sample by `READ_ACTIVITY`, strictly after
 * that sample's screenshot, and by nothing else, so no other read of activity can move it. The code sees `box`, the
 * live `samples` count, and `atSample()`.
 */
const onWindow = (code: string): string =>
  script(`(() => {
  const state = globalThis.__webtopsActivity;
  const counts = state.counts;
  let samples = 0;
  Object.defineProperty(state, "counts", {
    configurable: true,
    get() {
      samples += 1;
      if (samples === 1) {
        const box = document.getElementById("box");
        const atSample = () => samples;
        ${code}
      }
      return counts;
    },
  });
})();`);
/** A five-picture CSS intro: five backgrounds with `steps(5)` timing, started at sample 0's read. */
const stepsIntro = (durationMs: number): string =>
  page(
    BOX +
      onWindow(
        `const start = () => box.classList.add("intro");
${durationMs <= 300 ? "setTimeout(start, 80);" : "start();"}`,
      ),
    `<style>@keyframes intro { 0% { background: #111 } 20% { background: #222 } 40% { background: #333 } 60% { background: #444 } 80% { background: #555 } 100% { background: #666 } } #box.intro { animation: intro ${String(durationMs)}ms steps(5) forwards }</style>`,
  );
/** A DOM intro that changes the box every frame for 300 ms, and past sample 1 so a slow host cannot hide it. */
const rafIntro = page(
  BOX +
    onWindow(
      "let f = 0; let afterSample1 = 0; const end = performance.now() + 300; const loop = () => { if (atSample() >= 2) afterSample1 += 1; if (performance.now() >= end && afterSample1 >= 2) return; f += 1; box.style.width = `${Math.min(400, 80 + f * 4)}px`; requestAnimationFrame(loop); }; loop();",
    ),
);
/** One change, when the window opens, that then holds: a region's one settled change. */
const oneChange = page(BOX + onWindow('box.style.width = "200px";'));
type Expected = "pass" | "never-pass" | "not-evaluated" | "refuse";
/** A plant: its route, its page (given the server's other origin), what the reader must say, and the signal it needs. */
type Plant = readonly [string, (other: string) => string, Expected, RegExp?];

const fixed = (html: string) => (): string => html;

/** The page the driver tests serve as `/webgl-paint`, which passed under load (RW8b K1): here it never passes. */
const WEBGL_PAINT =
  '<!doctype html><html><body><canvas id="gl" width="60" height="40"></canvas><script>const canvas = document.getElementById("gl"); const g = canvas.getContext("webgl"); let tick = 0; const draw = () => { tick += 1; g.clearColor(0.2, 0.2, 0.2, 1); g.clear(g.COLOR_BUFFER_BIT); g.enable(g.SCISSOR_TEST); g.scissor(0, 0, tick % 2 === 0 ? 20 : 40, 40); g.clearColor(0.9, 0.9, 0.9, 1); g.clear(g.COLOR_BUFFER_BIT); g.disable(g.SCISSOR_TEST); g.drawArrays(g.POINTS, 0, 1); requestAnimationFrame(draw); }; requestAnimationFrame(draw);</script></body></html>';

const CANVAS_PLANTS: readonly Plant[] = [
  ["webgl-paint", fixed(WEBGL_PAINT), "never-pass", /draws \(webgl\)/u],
  [
    "c2d-toggle",
    fixed(canvasPage(D2, 2, draw2d('on ? "#0f0" : "#f00"'))),
    "never-pass",
    /draws \(2d\)/u,
  ],
  ["c2d-same", fixed(canvasPage(D2, 2, draw2d('"#f00"'))), "not-evaluated", /draws \(2d\)/u],
  ["c2d-once", fixed(once(D2, draw2d('"#f00"'))), "pass"],
  ["gl-clear-toggle", fixed(canvasPage(GL, 2, clearOnly("on"))), "never-pass", /draws \(webgl\)/u],
  [
    "bitmap-toggle",
    fixed(
      canvasPage(
        'const target = document.getElementById("loop").getContext("bitmaprenderer"); const off = new OffscreenCanvas(120, 80); const c = off.getContext("2d")',
        2,
        `${draw2d('on ? "#0f0" : "#f00"')}; target.transferFromImageBitmap(off.transferToImageBitmap())`,
      ),
    ),
    "never-pass",
    /draws \(bitmaprenderer\)/u,
  ],
  [
    "worker-toggle",
    fixed(
      page(
        CANVAS +
          script(
            "const off = document.getElementById(\"loop\").transferControlToOffscreen(); const code = \"onmessage = (m) => { const c = m.data.getContext('2d'); let n = 0; setInterval(() => { n += 1; c.fillStyle = n % 2 ? '#0f0' : '#f00'; c.fillRect(0, 0, 120, 80); }, 33); }\"; const worker = new Worker(URL.createObjectURL(new Blob([code]))); worker.postMessage(off, [off]);",
          ),
      ),
    ),
    "never-pass",
    /drawn by a worker/u,
  ],
  [
    "detached-drawn",
    fixed(
      page(
        BOX +
          script('const off = document.createElement("canvas"); const c = off.getContext("2d")') +
          every(2, draw2d('on ? "#0f0" : "#f00"')),
      ),
    ),
    "pass",
  ],
  [
    "detached-copied",
    fixed(
      canvasPage(
        'const off = document.createElement("canvas"); const c = off.getContext("2d"); const shown = document.getElementById("loop").getContext("2d")',
        2,
        `${draw2d('on ? "#0f0" : "#f00"')}; shown.drawImage(off, 0, 0)`,
      ),
    ),
    "never-pass",
    /draws \(2d\)/u,
  ],
  [
    "detached-transferred",
    fixed(page(BOX + script('document.createElement("canvas").transferControlToOffscreen();'))),
    "not-evaluated",
    /drawn by a worker/u,
  ],
];

const DOCUMENT_PLANTS: readonly Plant[] = [
  ["div-2", fixed(toggled(2)), "never-pass", /attribute change \(style\)/u],
  ["div-3", fixed(toggled(3)), "never-pass", /attribute change \(style\)/u],
  ["div-4", fixed(toggled(4)), "never-pass", /attribute change \(style\)/u],
  ["css-200", fixed(page(BOX, BLINK_CSS("200ms"))), "never-pass", /animation blink runs/u],
  ["css-233", fixed(page(BOX, BLINK_CSS("233ms"))), "never-pass", /animation blink runs/u],
  ["timer-200", fixed(timer(100)), "never-pass", /attribute change/u],
  ["timer-233", fixed(timer(117)), "never-pass", /attribute change/u],
  [
    "before-233",
    fixed(
      page(
        '<div id="box"></div>',
        '<style>@keyframes blink { 50% { background: #c00 } } #box::before { content: ""; display: block; width: 80px; height: 40px; background: #222; animation: blink 233ms steps(1) infinite }</style>',
      ),
    ),
    "never-pass",
    /animation blink runs/u,
  ],
  [
    "closed-root-toggle",
    fixed(
      page(
        '<div id="host"></div>' +
          script(
            'const root = document.getElementById("host").attachShadow({ mode: "closed" }); const box = document.createElement("div"); box.style.cssText = "height:40px;width:80px;background:#222"; root.append(box);',
          ) +
          every(2, 'box.style.width = on ? "200px" : "80px"'),
      ),
    ),
    "never-pass",
    /attribute change \(style\)/u,
  ],
  [
    "declared-closed-root",
    fixed(page('<div><template shadowrootmode="closed"><p>still</p></template></div>')),
    "not-evaluated",
    /declared closed shadow root/u,
  ],
  [
    "insert-rule",
    fixed(
      page(
        BOX +
          script("const sheet = document.styleSheets[0]") +
          every(
            2,
            'if (on && sheet.cssRules.length === 1) sheet.insertRule("#box { background: #c00 !important }", 1); if (!on && sheet.cssRules.length === 2) sheet.deleteRule(1)',
          ),
        "<style>body { color: #000 }</style>",
      ),
    ),
    "never-pass",
    /style sheet change/u,
  ],
  [
    "adopted-sheet",
    fixed(
      page(
        BOX +
          script("const sheet = new CSSStyleSheet(); document.adoptedStyleSheets = [sheet]") +
          every(2, 'sheet.replaceSync(on ? "#box { background: #c00 !important }" : "")'),
      ),
    ),
    "never-pass",
    /style sheet change/u,
  ],
  [
    "scroll",
    fixed(
      page(
        '<div id="box" style="height:40px;width:200px;overflow:auto"><div style="height:40px;background:#222"></div><div style="height:40px;background:#c00"></div></div>' +
          every(2, 'document.getElementById("box").scrollTop = on ? 40 : 0'),
      ),
    ),
    "never-pass",
    /scrolls/u,
  ],
  [
    "selection",
    fixed(
      page(
        '<p id="words">some words to select</p>' +
          every(
            2,
            'on ? getSelection().selectAllChildren(document.getElementById("words")) : getSelection().removeAllRanges()',
          ),
      ),
    ),
    "never-pass",
    /selection change/u,
  ],
  [
    "smil-233",
    fixed(smil('dur="233ms" repeatCount="indefinite"')),
    "never-pass",
    /SVG animation runs/u,
  ],
  ["smil-ended", fixed(smil('dur="50ms" fill="freeze"')), "pass"],
  // An early intro that paints several pictures moves, whatever its duration, and so does an every-frame one.
  ["css-steps-300", fixed(stepsIntro(300)), "refuse"],
  ["css-steps-500", fixed(stepsIntro(500)), "refuse"],
  ["css-steps-700", fixed(stepsIntro(700)), "refuse"],
  ["css-steps-900", fixed(stepsIntro(900)), "refuse"],
  ["css-steps-1250", fixed(stepsIntro(1250)), "refuse"],
  ["raf-intro-300", fixed(rafIntro), "refuse"],
  // One change after the window opened, still thereafter: a region settles early on one change.
  ["one-change", fixed(oneChange), "pass"],
  ["still", fixed(page(BOX)), "pass"],
  [
    "one-shot",
    fixed(
      page(
        BOX,
        "<style>@keyframes grow { to { width: 200px } } #box { animation: grow 50ms forwards }</style>",
      ),
    ),
    "pass",
  ],
];

/** A short change every 233 ms: it starts and ends between two samples, so only its start can show it. */
const everyTick = (code: string, head = ""): string =>
  page(
    BOX +
      script(`const box = document.getElementById("box"); setInterval(() => { ${code} }, 233);`),
    head,
  );
const SMIL_GAPPED =
  '<svg width="200" height="40"><rect width="40" height="30" fill="#222"><animate id="b" attributeName="x" from="0" to="100" calcMode="discrete" dur="50ms" begin="0s;b.end+183ms"/></rect></svg>';
const STARTS_PLANTS: readonly Plant[] = [
  [
    "waapi-233",
    fixed(
      everyTick('box.animate([{ background: "#222" }, { background: "#c00" }], { duration: 50 });'),
    ),
    "never-pass",
    /animation starts/u,
  ],
  [
    "animation-object-233",
    fixed(
      everyTick(
        'new Animation(new KeyframeEffect(box, [{ background: "#222" }, { background: "#c00" }], { duration: 50 })).play();',
      ),
    ),
    "never-pass",
    /animation starts/u,
  ],
  ["smil-gapped", fixed(page(SMIL_GAPPED)), "never-pass", /SVG animation begins/u],
  [
    "css-retrigger-233",
    fixed(
      everyTick(
        'box.style.animation = "none"; void box.offsetWidth; box.style.animation = "flash 50ms";',
        "<style>@keyframes flash { 50% { background: #c00 } }</style>",
      ),
    ),
    "never-pass",
    /animation starts/u,
  ],
  [
    "transition-233",
    fixed(
      everyTick(
        'box.style.background = box.style.background === "rgb(204, 0, 0)" ? "#222" : "#c00";',
        "<style>#box { transition: background 50ms }</style>",
      ),
    ),
    "never-pass",
    /transition starts/u,
  ],
  [
    "focus-233",
    fixed(
      page(
        '<input id="field" style="caret-color: transparent">' +
          script(
            'const field = document.getElementById("field"); setInterval(() => { field.focus(); setTimeout(() => field.blur(), 40); }, 233);',
          ),
      ),
    ),
    "never-pass",
    /focus moves/u,
  ],
];

const MEDIA_PLANTS: readonly Plant[] = [
  ["gif", fixed(image("gifMoving")), "never-pass", /animated image/u],
  ["apng", fixed(image("pngMoving")), "never-pass", /animated image/u],
  ["webp", fixed(image("webpMoving")), "never-pass", /animated image/u],
  ["avif", fixed(image("avifMoving")), "never-pass", /animated image/u],
  [
    "css-gif",
    fixed(
      page(
        `<div style="width:40px;height:40px;background-image:url(data:image/gif;base64,${IMAGES.gifMoving})"></div>`,
      ),
    ),
    "never-pass",
    /animated image/u,
  ],
  ["gif-still", fixed(image("gifStill")), "pass"],
  ["png-still", fixed(image("pngStill")), "pass"],
  ["webp-still", fixed(image("webpStill")), "pass"],
  ["avif-still", fixed(image("avifStill")), "pass"],
  [
    "svg-image",
    fixed(
      page(
        `<img width="200" height="40" src="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="40"><rect width="40" height="30"><animate attributeName="x" values="0;100" dur="233ms" calcMode="discrete" repeatCount="indefinite"/></rect></svg>')}">`,
      ),
    ),
    "never-pass",
    /animated image/u,
  ],
  [
    "broken-gif",
    fixed(
      page('<img width="40" height="40" alt="x" src="data:image/gif;base64,R0lGODlhCAAIAA==">'),
    ),
    "not-evaluated",
    /cannot be read/u,
  ],
  [
    "cross-origin-gif",
    (other) => page(`<img width="40" height="40" src="${other}/still.gif">`),
    "not-evaluated",
    /cannot be read/u,
  ],
  [
    "marquee",
    fixed(page('<marquee style="width:200px">moving words</marquee>')),
    "never-pass",
    /moves by itself/u,
  ],
  ["progress", fixed(page("<progress></progress>")), "never-pass", /moves by itself/u],
  [
    "frame",
    fixed(page('<iframe src="/still" width="100" height="60"></iframe>')),
    "not-evaluated",
    /frame content/u,
  ],
  ["caret", fixed(page('<input id="field" autofocus>')), "not-evaluated", /caret blinks/u],
  [
    "caret-clear",
    fixed(page('<input id="field" autofocus style="caret-color: transparent">')),
    "pass",
  ],
];

const DATA_PLANTS: readonly Plant[] = [
  ["unnamed", fixed(ticking("")), "pass"],
  [
    "named-by-selector",
    fixed(ticking("<style>.never[data-tick] { color: red }</style>")),
    "not-evaluated",
    /attribute change \(data-tick\)/u,
  ],
  [
    "named-inside-not",
    fixed(ticking("<style>.never:not([data-tick='x']) { color: red }</style>")),
    "not-evaluated",
    /data-tick/u,
  ],
  [
    "named-by-attr",
    fixed(ticking("<style>.never::after { content: attr(data-tick) }</style>")),
    "not-evaluated",
    /data-tick/u,
  ],
  [
    "named-in-shadow",
    fixed(
      ticking(
        "",
        '<div id="host"></div><script>document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = "<style>.never[data-tick] { color: red }</style>";</script>',
      ),
    ),
    "not-evaluated",
    /data-tick/u,
  ],
  [
    "named-in-adopted",
    fixed(
      ticking(
        "",
        '<script>const sheet = new CSSStyleSheet(); sheet.replaceSync(".never[data-tick] { color: red }"); document.adoptedStyleSheets = [sheet];</script>',
      ),
    ),
    "not-evaluated",
    /data-tick/u,
  ],
  [
    "unreadable-sheet",
    (other) => ticking(`<link rel="stylesheet" href="${other}/empty.css">`),
    "not-evaluated",
    /data-tick/u,
  ],
];

const WEBGPU = `const adapter = (await navigator.gpu.requestAdapter()) ?? (await navigator.gpu.requestAdapter({ forceFallbackAdapter: true }));
const device = await adapter.requestDevice();
const context = document.getElementById("loop").getContext("webgpu");
const format = navigator.gpu.getPreferredCanvasFormat();
context.configure({ device, format, alphaMode: "premultiplied" });
const paint = (on) => {
  const encoder = device.createCommandEncoder();
  encoder.beginRenderPass({ colorAttachments: [{ view: context.getCurrentTexture().createView(), clearValue: { r: on, g: 0, b: 0, a: 0.5 }, loadOp: "clear", storeOp: "store" }] }).end();
  device.queue.submit([encoder.finish()]);
};`;
/** A webgpu canvas over a patterned background, so a stack that renders nothing still shows a painted box. */
const webgpu = (loop: string): string =>
  page(
    `<canvas id="loop" width="120" height="80" style="background:linear-gradient(90deg,#333,#ccc)"></canvas><script type="module">${WEBGPU}\n${loop}</script>`,
  );
const WEBGPU_PLANTS: readonly Plant[] = [
  [
    "webgpu-toggle",
    fixed(
      webgpu(
        "let n = 0; const loop = () => { paint(Math.floor(n / 2) % 2); n += 1; requestAnimationFrame(loop); }; loop();",
      ),
    ),
    "never-pass",
    /draws \(webgpu\)/u,
  ],
  [
    "webgpu-same",
    fixed(webgpu("const loop = () => { paint(0); requestAnimationFrame(loop); }; loop();")),
    "never-pass",
    /draws \(webgpu\)/u,
  ],
];

const ACK = { reason: "the same frame each time", unseen_activity: true };
const ALLOW_PLANTS: readonly Plant[] = [
  ["unseen-same", fixed(canvasPage(D2, 2, draw2d('"#f00"'))), "pass", /draws \(2d\)/u],
  [
    "unseen-toggle",
    fixed(canvasPage(D2, 2, draw2d('on ? "#0f0" : "#f00"'))),
    "refuse",
    /draws \(2d\)/u,
  ],
];

const FILES: Readonly<Record<string, readonly [string, Buffer | string]>> = {
  "/empty.css": ["text/css", "body { color: #000 }"],
  "/still.gif": ["image/gif", Buffer.from(IMAGES.gifStill, "base64")],
};
const BLANK = "<!doctype html><title>still</title>";

/** Serves the plants by route; `localhost` is a second origin to the same server. */
async function serve(plants: readonly Plant[]): Promise<{ origin: string; other: string }> {
  let other = "";
  const pages = new Map(plants.map(([route, html]) => [`/${route}`, html]));
  const answer = (path: string): readonly [string, Buffer | string] =>
    FILES[path] ?? ["text/html", pages.get(path)?.(other) ?? BLANK];
  const server = createServer((request, response) => {
    const [type, body] = answer(request.url ?? "/");
    response.writeHead(200, { "content-type": type }).end(body);
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  other = `http://localhost:${String(port)}`;
  return { origin: `http://127.0.0.1:${String(port)}`, other };
}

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

function contextFor(dir: string): LayerContext {
  return {
    cwd: dir,
    config: cfg({ class: "web-app" }),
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

/** Drives one batch of plants and returns each one's cell, as the rig wrote it. */
async function drive(
  plants: readonly Plant[],
  motionAllow: readonly EssentialMotion[] = [],
  browserArgs = "",
): Promise<readonly MotionCell[]> {
  const { origin } = await serve(plants);
  const dir = project();
  const context = contextFor(dir);
  const report = join(context.outDir, "rendered", "report.json");
  const cells = plants.map(([route]) => ({
    route: `/${route}`,
    width: 640,
    height: 480,
    reducedMotion: true,
  }));
  // A page whose layout never holds still settles at the timeout; its motion window is read all the same.
  const settle = { quietMs: 200, stableSamples: 2, sampleMs: 50, timeoutMs: 1500 };
  const request = writeRequest(context, {
    ...driverRequest(context, origin, cells, settle, report),
    motionAllow,
  });
  const run = await realExec(process.execPath, [join(import.meta.dirname, "drive.mjs"), request], {
    cwd: dir,
    env: { ...process.env, WEBTOPS_CHROMIUM_ARGS: browserArgs },
    timeoutMs: 240_000,
  });
  expect(run.code, run.stderr).toBe(0);
  const parsed: unknown = JSON.parse(readFileSync(report, "utf8"));
  if (!isReport(parsed))
    throw new Error(`the report is not the rig's: ${JSON.stringify(parsed).slice(0, 900)}`);
  return parsed.cells;
}

const matches = (expected: Expected, verdict: string): boolean =>
  expected === "never-pass" ? verdict !== "pass" : verdict === expected;

const sourcesOf = (cell: MotionCell): string =>
  (cell.motion?.activity ?? []).map((one) => one.source).join("; ");

const shows = (signal: RegExp | undefined, sources: string): boolean =>
  signal === undefined || signal.test(sources);

/** One plant's reading in words, empty when it is what it must be. */
function misread(
  [route, , expected, signal]: Plant,
  cell: MotionCell | undefined,
): readonly string[] {
  if (cell === undefined) return [`${route}: no cell`];
  const verdict = judgeMotion({ version: 1, cells: [cell] }).verdict;
  const sources = sourcesOf(cell);
  return matches(expected, verdict) && shows(signal, sources)
    ? []
    : [`${route}: ${verdict}, activity [${sources}]`];
}

const wrong = (plants: readonly Plant[], cells: readonly MotionCell[]): readonly string[] =>
  plants.flatMap((plant, at) => misread(plant, cells[at]));

/** Each batch is one rig run. They run four at a time, as the driver's own tests do. */
const BATCHES: Readonly<Record<string, () => Promise<readonly string[]>>> = {
  canvases: async () => wrong(CANVAS_PLANTS, await drive(CANVAS_PLANTS)),
  document: async () =>
    wrong(DOCUMENT_PLANTS.slice(0, 10), await drive(DOCUMENT_PLANTS.slice(0, 10))),
  styles: async () => wrong(DOCUMENT_PLANTS.slice(10), await drive(DOCUMENT_PLANTS.slice(10))),
  media: async () => wrong(MEDIA_PLANTS, await drive(MEDIA_PLANTS)),
  data: async () => wrong(DATA_PLANTS, await drive(DATA_PLANTS)),
  allow: async () =>
    wrong(ALLOW_PLANTS, await drive(ALLOW_PLANTS, [{ selector: "#loop", ...ACK }])),
  // The flag alone is the stack that renders nothing where there is no GPU: only the draw count can tell.
  starts: async () => wrong(STARTS_PLANTS, await drive(STARTS_PLANTS)),
  webgpu: async () =>
    wrong(WEBGPU_PLANTS, await drive(WEBGPU_PLANTS, [], "--enable-unsafe-webgpu")),
};
const TOGETHER = [
  ["document", "styles", "canvases", "allow"],
  ["media", "data", "webgpu", "starts"],
] as const;

async function readAll(): Promise<ReadonlyMap<string, readonly string[]>> {
  const found = new Map<string, readonly string[]>();
  for (const group of TOGETHER) {
    const read = await Promise.all(
      group.map(async (name) => [name, await BATCHES[name]?.()] as const),
    );
    for (const [name, wrongs] of read) found.set(name, wrongs ?? ["no such batch"]);
  }
  return found;
}

describe.skipIf(insideStryker || scopeCoverage)("W-43 reads what went on, seen or not", () => {
  let all: Promise<ReadonlyMap<string, readonly string[]>> | undefined;
  const read = async (batch: string): Promise<readonly string[] | undefined> => {
    all ??= readAll();
    return (await all).get(batch);
  };

  it.each([
    ["document", "changes of the document"],
    ["styles", "style sheets, scrolling, selection, SVG animation and what stays still"],
    ["canvases", "every kind of canvas, drawn in the page, by a worker or out of it"],
    ["media", "images, frames and the caret"],
    ["data", "data attributes, by whether a style sheet names them"],
    [
      "allow",
      "an unseen_activity entry: the same frame redrawn passes, what is seen still refuses",
    ],
    ["webgpu", "a webgpu canvas on a stack that renders it or not"],
    ["starts", "short work that starts and ends between two samples"],
  ])(
    "%s: judges %s",
    async (batch) => {
      expect(await read(batch)).toEqual([]);
    },
    600_000,
  );
});
