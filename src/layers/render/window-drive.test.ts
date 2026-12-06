import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { realExec } from "../../gate/exec.ts";
import { cfg, tempProject } from "../../gate/testkit.ts";
import type { LayerContext } from "../../gate/types.ts";
import { judgeMotion } from "../motion/judge.ts";
import { isReport } from "../motion/report.ts";
import type { MotionCell } from "../motion/types.ts";
import { driverRequest, writeRequest } from "./request.ts";

/**
 * What the motion window does to the page it watches, and how it judges a canvas (WEB_TOPS.md section 7), through the
 * real rig in Chromium.
 */

const KIT = resolve(import.meta.dirname, "../../..");
/** A browser run proves the rig; it kills no mutant a stand-in does and is too slow to repeat (R112). */
const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;
const made: (() => void)[] = [];
const servers: Server[] = [];
afterEach(() => {
  for (const cleanup of made.splice(0)) cleanup();
});
afterAll(() => {
  for (const server of servers.splice(0)) server.close();
});

const page = (body: string, head = ""): string =>
  `<!doctype html><html><head><meta charset="utf-8">${head}</head><body style="margin:20px">${body}</body></html>`;
const script = (code: string): string => `<script>${code}</script>`;

/** A plant: its route, its page, and the verdict the reader must give. */
type Expected = "pass" | "refuse" | "not-evaluated" | "not-pass";
type Plant = readonly [route: string, html: string, expected: Expected];

interface Served {
  readonly origin: string;
  /** What the pages told the server: the text after `/beacon?` of each request. */
  readonly beacons: string[];
}

async function serve(plants: readonly Plant[]): Promise<Served> {
  const pages = new Map(plants.map(([route, html]) => [`/${route}`, html]));
  const beacons: string[] = [];
  const server = createServer((request, response) => {
    const url = request.url ?? "/";
    if (url.startsWith("/beacon?")) beacons.push(url.slice("/beacon?".length));
    const found = pages.get(url) ?? "<!doctype html><title>still</title>";
    response.writeHead(200, { "content-type": "text/html" }).end(found);
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return { origin: `http://127.0.0.1:${String(port)}`, beacons };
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

/** Drives the plants through the rig and returns each one's cell, with what the pages told the server. */
async function drive(plants: readonly Plant[]): Promise<{
  readonly cells: readonly MotionCell[];
  readonly beacons: readonly string[];
}> {
  const served = await serve(plants);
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
  const request = writeRequest(
    context,
    driverRequest(context, served.origin, cells, settle, report),
  );
  const run = await realExec(process.execPath, [join(import.meta.dirname, "drive.mjs"), request], {
    cwd: dir,
    env: process.env,
    timeoutMs: 240_000,
  });
  expect(run.code, run.stderr).toBe(0);
  const parsed: unknown = JSON.parse(readFileSync(report, "utf8"));
  if (!isReport(parsed))
    throw new Error(`the report is not the rig's: ${JSON.stringify(parsed).slice(0, 900)}`);
  return { cells: parsed.cells, beacons: served.beacons };
}

/** What a verdict must be: the one wanted, or for `not-pass` anything but a pass. */
const meets = (expected: Expected, verdict: string): boolean =>
  expected === "not-pass" ? verdict !== "pass" : verdict === expected;

/** One plant's reading in words, empty when it is what it must be. */
function misread([route, , expected]: Plant, cell: MotionCell | undefined): readonly string[] {
  if (cell === undefined) return [`${route}: no cell`];
  const reading = judgeMotion({ version: 1, cells: [cell] });
  if (meets(expected, reading.verdict)) return [];
  const why = reading.verdict === "refuse" ? reading.findings.map((f) => f.message).join("; ") : "";
  return [`${route}: ${reading.verdict} (wanted ${expected}) ${why}`];
}

const wrong = (plants: readonly Plant[], cells: readonly MotionCell[]): readonly string[] =>
  plants.flatMap((plant, at) => misread(plant, cells[at]));

/**
 * A page that counts the writes made to `adoptedStyleSheets`, its own apart. After the first write that is not its own
 * (the rig adopting its sheet, once, before the window) it waits 1.5 s, well inside the window, and tells the server
 * how many more there were. A rig that adopts and removes its sheet around each screenshot writes every step.
 */
const SHEET_WRITES = page(
  "<p>still</p>" +
    script(`
const writes = [];
let own = false;
let first = null;
for (const kind of [Document, ShadowRoot]) {
  const descriptor = Object.getOwnPropertyDescriptor(kind.prototype, "adoptedStyleSheets");
  Object.defineProperty(kind.prototype, "adoptedStyleSheets", {
    ...descriptor,
    set(value) {
      if (!own) {
        const now = performance.now();
        writes.push(now);
        if (first === null) {
          first = now;
          setTimeout(() => void fetch("/beacon?later=" + String(writes.filter((at) => at > first && at <= first + 1500).length)), 1500);
        }
      }
      descriptor.set.call(this, value);
    },
  });
}
own = true;
document.adoptedStyleSheets = [new CSSStyleSheet()];
own = false;
`),
);

/**
 * Runs `code` the given time after the rig first writes `adoptedStyleSheets`, which it does once, as the window opens:
 * a paint planted 150 ms later lands in the first step, and one planted a second later lands mid-window, whatever the
 * speed of the host. The page writes none of its own.
 */
const after = (ms: number, code: string): string =>
  script(`
let started = false;
for (const kind of [Document, ShadowRoot]) {
  const descriptor = Object.getOwnPropertyDescriptor(kind.prototype, "adoptedStyleSheets");
  Object.defineProperty(kind.prototype, "adoptedStyleSheets", {
    ...descriptor,
    set(value) {
      if (!started) {
        started = true;
        setTimeout(() => { ${code} }, ${String(ms)});
      }
      descriptor.set.call(this, value);
    },
  });
}`);

const GL = `const g = document.getElementById("loop").getContext("webgl2");
const paint = (tick) => {
  g.disable(g.SCISSOR_TEST); g.clearColor(0, 0, 1, 1); g.clear(g.COLOR_BUFFER_BIT);
  g.enable(g.SCISSOR_TEST); g.scissor(10, 10, 60, 40); g.clearColor(1, tick % 2, 0, 1); g.clear(g.COLOR_BUFFER_BIT);
  g.drawArrays(g.POINTS, 0, 1);
};`;
const D2 = `const c = document.getElementById("loop").getContext("2d");
const paint = (tick) => { c.fillStyle = "#fff"; c.fillRect(0, 0, 120, 80); c.fillStyle = tick % 2 ? "#0f0" : "#f00"; c.fillRect(10, 10, 60, 40); };`;
const CANVAS = '<canvas id="loop" width="120" height="80"></canvas>';
const FAR = `<div style="height:2000px">tall</div>${CANVAS}`;
const EARLY = 150;
const LATE = 1100;
const CONTINUES =
  "let n = 0; const go = () => { paint(Math.floor(n / 2)); n += 1; requestAnimationFrame(go); }; go();";
const SAME = "const go = () => { paint(0); requestAnimationFrame(go); }; go();";

/** Toggles the picture every frame for `ms`, then leaves a final one on the canvas. */
const runTo = (ms: number): string =>
  `const until = performance.now() + ${String(ms)}; let n = 0; const go = () => { if (performance.now() < until) { paint(n % 2); n += 1; requestAnimationFrame(go); } else { paint(1); } }; go();`;

/** A canvas drawn once, before the window, under a cover that a class turns on. */
const OVER = `<div style="position:relative;width:120px;height:80px">${CANVAS}<div id="cover"></div></div>`;
const COVER_CSS =
  "<style>#cover { position: absolute; inset: 0 } #cover.on::after { content: ''; position: absolute; inset: 0; background: #c00 }</style>";
const FILTER_ON = 'document.getElementById("loop").style.filter = "invert(1)";';
const COVER_ON = 'document.getElementById("cover").className = "on";';

const CANVAS_PLANTS: readonly Plant[] = [
  ["gl-first-paint", page(CANVAS + script(GL) + after(EARLY, "paint(0);")), "pass"],
  ["c2d-first-paint", page(CANVAS + script(D2) + after(EARLY, "paint(0);")), "pass"],
  // One change, in the second step: the load that delays a first frame is still a first paint.
  ["gl-first-frame-300", page(CANVAS + script(GL) + after(300, "paint(0);")), "pass"],
  ["c2d-first-frame-300", page(CANVAS + script(D2) + after(300, "paint(0);")), "pass"],
  // Two pictures, two changes, however early: refused.
  // One change first seen at the third step or later is not a first paint: the page was not settled.
  ["gl-change-600", page(CANVAS + script(GL) + after(600, "paint(0);")), "refuse"],
  ["c2d-change-600", page(CANVAS + script(D2) + after(600, "paint(0);")), "refuse"],
  ["gl-change-900", page(CANVAS + script(GL) + after(900, "paint(0);")), "refuse"],
  ["gl-change-1500", page(CANVAS + script(GL) + after(1500, "paint(0);")), "refuse"],
  // A picture and back is two changes.
  [
    "gl-change-and-back",
    page(
      CANVAS +
        script(GL) +
        after(100, "paint(0); setTimeout(() => paint(1), 300); setTimeout(() => paint(0), 600);"),
    ),
    "refuse",
  ],
  [
    "gl-two-pictures",
    page(CANVAS + script(GL) + after(100, "paint(0); setTimeout(() => paint(1), 300);")),
    "refuse",
  ],
  [
    "c2d-two-pictures",
    page(CANVAS + script(D2) + after(100, "paint(0); setTimeout(() => paint(1), 300);")),
    "refuse",
  ],
  // Motion from the window's opening that stops: an intro is motion.
  ["gl-run-to-700", page(CANVAS + script(GL) + after(0, runTo(700))), "not-pass"],
  ["c2d-run-to-700", page(CANVAS + script(D2) + after(0, runTo(700))), "not-pass"],
  ["gl-run-to-1250", page(CANVAS + script(GL) + after(0, runTo(1250))), "not-pass"],
  ["c2d-run-to-1250", page(CANVAS + script(D2) + after(0, runTo(1250))), "not-pass"],
  ["gl-first-paint-late", page(CANVAS + script(GL) + after(LATE, "paint(0);")), "refuse"],
  ["c2d-first-paint-late", page(CANVAS + script(D2) + after(LATE, "paint(0);")), "refuse"],
  // The same frame redrawn until 700 ms, then left: drawing after the second step, whatever the pixels do.
  [
    "gl-same-until-700",
    page(
      CANVAS +
        script(GL) +
        after(
          0,
          "const until = performance.now() + 700; const go = () => { paint(0); if (performance.now() < until) requestAnimationFrame(go); }; go();",
        ),
    ),
    "not-evaluated",
  ],
  // A static canvas, and a change over it that is not the canvas's own: judged as a page region is.
  // CSS on the canvas element itself changes its pixels with no draw of its own: judged as a page region is.
  [
    "canvas-css-filter-300",
    page(CANVAS + script(D2 + "; paint(0);") + after(300, FILTER_ON)),
    "refuse",
  ],
  [
    "canvas-css-filter-150",
    page(CANVAS + script(D2 + "; paint(0);") + after(150, FILTER_ON)),
    "pass",
  ],
  [
    "overlay-over-canvas-300",
    page(OVER + script(D2 + "; paint(0);") + after(300, COVER_ON), COVER_CSS),
    "refuse",
  ],
  [
    "overlay-over-canvas-150",
    page(OVER + script(D2 + "; paint(0);") + after(150, COVER_ON), COVER_CSS),
    "pass",
  ],
  ["gl-paint-then-toggle", page(CANVAS + script(GL) + after(EARLY, CONTINUES)), "refuse"],
  ["c2d-paint-then-toggle", page(CANVAS + script(D2) + after(EARLY, CONTINUES)), "refuse"],
  ["gl-paint-then-same", page(CANVAS + script(GL) + after(EARLY, SAME)), "not-evaluated"],
  // A one-colour clear is still never painted, whenever it comes.
  [
    "gl-clear-once",
    page(
      CANVAS +
        script('const g = document.getElementById("loop").getContext("webgl2");') +
        after(EARLY, "g.clearColor(0, 0, 1, 1); g.clear(g.COLOR_BUFFER_BIT);"),
    ),
    "not-evaluated",
  ],
  ["gl-far-first-paint", page(FAR + script(GL) + after(EARLY, "paint(0);")), "pass"],
  ["gl-far-continues", page(FAR + script(GL) + after(EARLY, CONTINUES)), "refuse"],
  ["c2d-far-first-paint", page(FAR + script(D2) + after(EARLY, "paint(0);")), "pass"],
  ["c2d-far-continues", page(FAR + script(D2) + after(EARLY, CONTINUES)), "refuse"],
];

describe.skipIf(insideStryker)("the motion window leaves the page alone", () => {
  it("adopts the caret sheet once for the whole window, not around each screenshot", async () => {
    const plants: readonly Plant[] = [["sheet-writes", SHEET_WRITES, "pass"]];
    const { cells, beacons } = await drive(plants);
    expect(wrong(plants, cells)).toEqual([]);
    // One answer from each of the two renders, every one of them "no more writes after the first".
    expect(beacons).toEqual(["later=0", "later=0"]);
  }, 300_000);
});

/** A field the page keeps from blinking a caret, and what makes it blink while the window runs: the rig reads the computed style, so any way CSS has will do. */
const FIELD = (attributes: string): string => `<input id="f" ${attributes}>`;
const BY_ID = (id: string): string => `document.getElementById("${id}")`;
const CARET_PLANTS: readonly Plant[] = [
  ["caret-hidden-still", page(FIELD('autofocus style="caret-color: transparent"')), "pass"],
  [
    "caret-inline-300",
    page(
      FIELD('autofocus style="caret-color: transparent"') +
        after(300, 'document.getElementById("f").style.caretColor = "red";'),
    ),
    "not-evaluated",
  ],
  [
    "caret-class-300",
    page(
      FIELD("autofocus") + after(300, 'document.getElementById("f").className = "lit";'),
      "<style>input { caret-color: transparent } .lit { caret-color: red }</style>",
    ),
    "not-evaluated",
  ],
  [
    "caret-focus-300",
    page(
      FIELD("") + after(300, 'document.getElementById("f").focus();'),
      "<style>input { outline: none }</style>",
    ),
    "not-evaluated",
  ],
  [
    "caret-sheet-300",
    page(
      FIELD('autofocus style="caret-color: transparent"') +
        after(
          300,
          'const sheet = new CSSStyleSheet(); sheet.replaceSync("input { caret-color: red !important }"); document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];',
        ),
    ),
    "not-evaluated",
  ],
  // Ways the cascade changes a caret that no write to the field or its ancestors names (QA's five).
  [
    "caret-sibling-class-300",
    page(
      '<span id="s"></span><input id="f" autofocus>' +
        after(300, `${BY_ID("s")}.className = "on";`),
      "<style>input { caret-color: transparent } .on + input { caret-color: red }</style>",
    ),
    "not-evaluated",
  ],
  [
    "caret-has-child-300",
    page(
      '<form id="form"><input id="f" autofocus></form>' +
        after(
          300,
          `const flag = document.createElement("div"); flag.className = "flag"; ${BY_ID("form")}.append(flag);`,
        ),
      "<style>input { caret-color: transparent } form:has(.flag) input { caret-color: red }</style>",
    ),
    "not-evaluated",
  ],
  [
    "caret-checked-property-300",
    page(
      '<input type="checkbox" id="c" style="position: absolute; left: -999px"><input id="f" autofocus>' +
        after(300, `${BY_ID("c")}.checked = true;`),
      "<style>#f { caret-color: transparent } #c:checked ~ #f { caret-color: red }</style>",
    ),
    "not-evaluated",
  ],
  [
    "caret-placeholder-value-300",
    page(
      '<input id="f" placeholder="name" autofocus>' + after(300, `${BY_ID("f")}.value = "x";`),
      "<style>input { color: transparent; caret-color: red } input:placeholder-shown { caret-color: transparent } ::placeholder { color: transparent }</style>",
    ),
    "not-evaluated",
  ],
  [
    "caret-animate-300",
    page(
      FIELD("autofocus") +
        after(
          300,
          `${BY_ID("f")}.animate([{ caretColor: "red" }, { caretColor: "red" }], { duration: 1, fill: "forwards" });`,
        ),
      "<style>input { caret-color: transparent }</style>",
    ),
    "not-evaluated",
  ],
  // Controls: a hidden caret that stays hidden, however the page styles it, is still a pass.
  [
    "caret-placeholder-still",
    page(
      '<input id="f" placeholder="name" autofocus>',
      "<style>input { caret-color: red } input:placeholder-shown { caret-color: transparent } ::placeholder { color: transparent }</style>",
    ),
    "pass",
  ],
  [
    "caret-transition-hidden",
    page(FIELD('autofocus style="caret-color: transparent; transition: caret-color 2s"')),
    "pass",
  ],
];

describe.skipIf(insideStryker)("the caret is read as the page styles it", () => {
  it("is not-evaluated when the cascade brings one by a way no write names, and a hidden one stays a pass", async () => {
    const { cells } = await drive(CARET_PLANTS);
    expect(wrong(CARET_PLANTS, cells)).toEqual([]);
  }, 300_000);

  it("moves no pixel: a field whose caret transitions, read at every sample, leaves the window still", async () => {
    const plants: readonly Plant[] = [
      [
        "visible-transition",
        page(FIELD('autofocus style="caret-color: red; transition: caret-color 2s"')),
        "not-evaluated",
      ],
      [
        "visible-transition-caret-only",
        page(FIELD('autofocus style="caret-color: red; transition: caret-color 5s"')),
        "not-evaluated",
      ],
      [
        "hidden-transition",
        page(FIELD('autofocus style="caret-color: transparent; transition: caret-color 2s"')),
        "pass",
      ],
    ];
    const { cells } = await drive(plants);
    expect(wrong(plants, cells)).toEqual([]);
    expect(cells.map((cell) => cell.motion?.pageChanged)).toEqual([false, false, false]);
  }, 300_000);
});

describe.skipIf(insideStryker)("a canvas is judged as a page region is", () => {
  it("passes a first paint in the first step, and refuses a late one, a change in the last steps, or a restart", async () => {
    const { cells } = await drive(CANVAS_PLANTS);
    expect(wrong(CANVAS_PLANTS, cells)).toEqual([]);
  }, 300_000);
});

// A 2 s clip of moving test bars (64 x 48, VP8 in WebM, 7.7 KB, made with ffmpeg's `testsrc2`) and a grey 64 x 48 poster.
// Chromium's headless build plays open formats only, so the clip is VP8.
const CLIP =
  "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";
const POSTER =
  "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAUElEQVR4nO3PwQkAIBDAMAXnvtkdwkcQmgnaPTPrZ0cHvGpAa0BrQGtAa0BrQGtAa0BrQGtAa0BrQGtAa0BrQGtAa0BrQGtAa0BrQGtAa0C7AdkCONwL+ZUAAAAASUVORK5CYII=";
const VIDEO = (attributes: string): string =>
  `<video id="loop" width="160" height="120" muted playsinline preload="auto" ${attributes} src="data:video/webm;base64,${CLIP}"></video>`;
const WITH_POSTER = `poster="data:image/png;base64,${POSTER}"`;
/** Waits for the first frame to be decoded, so the one change planted is the poster giving way to it. */
const FIRST_FRAME = `const v = document.getElementById("loop"); const ready = new Promise((done) => { if (v.readyState >= 2) done(); else v.addEventListener("loadeddata", () => done(), { once: true }); });`;
/** A seek takes the poster down and shows a frame, and the video says so with `seeked`: its own activity. */
const SEEK = "ready.then(() => { v.currentTime = 0.2; });";

/** The poster taken off by script: no media event of the video's own. */
const DROP_POSTER = 'ready.then(() => v.removeAttribute("poster"));';

const VIDEO_PLANTS: readonly Plant[] = [
  // Many changes: the same rule as a canvas, so a playing video refuses.
  ["video-plays", page(VIDEO("autoplay loop")), "refuse"],
  ["video-still", page(VIDEO(WITH_POSTER)), "pass"],
  // One change, the poster giving way to a frame, first seen at the first or second step.
  [
    "video-poster-to-frame",
    page(VIDEO(WITH_POSTER) + script(FIRST_FRAME) + after(150, SEEK)),
    "pass",
  ],
  [
    "video-poster-to-frame-300",
    page(VIDEO(WITH_POSTER) + script(FIRST_FRAME) + after(300, SEEK)),
    "pass",
  ],
  // Taken off by script, the poster is no activity of the video's: judged as a page region is, it must begin in step 1.
  [
    "video-poster-dropped-150",
    page(VIDEO(WITH_POSTER) + script(FIRST_FRAME) + after(150, DROP_POSTER)),
    "pass",
  ],
  [
    "video-poster-dropped-300",
    page(VIDEO(WITH_POSTER) + script(FIRST_FRAME) + after(300, DROP_POSTER)),
    "refuse",
  ],
  // The same change first seen at the third step or later: the page was not settled.
  [
    "video-poster-change-600",
    page(VIDEO(WITH_POSTER) + script(FIRST_FRAME) + after(600, SEEK)),
    "refuse",
  ],
  [
    "video-poster-change-1100",
    page(VIDEO(WITH_POSTER) + script(FIRST_FRAME) + after(1100, SEEK)),
    "refuse",
  ],
];

describe.skipIf(insideStryker)("a video is judged as a canvas is", () => {
  it("refuses one that plays and one whose poster gives way late, and passes a poster giving way once, early", async () => {
    const { cells } = await drive(VIDEO_PLANTS);
    expect(wrong(VIDEO_PLANTS, cells)).toEqual([]);
  }, 300_000);
});
