import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FOCUS_DIFF_MIN, judgeFocus } from "../focus/judge.ts";
import { judgeMotion } from "../motion/judge.ts";
import { isReport as isMotionReport } from "../motion/report.ts";
import type { MotionFacts, MotionMedia } from "../motion/types.ts";
import { isReport as isFocusReport } from "../focus/report.ts";
import type { FocusFacts } from "../focus/types.ts";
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
/** A tab order that cannot leave its second element: focus is pulled straight back, a trap. */
const TRAPPED =
  '<!doctype html><html><body><button id="first">first</button><button id="held">held</button><script>const held = document.getElementById("held"); held.addEventListener("blur", () => held.focus());</script></body></html>';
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
  media: [],
};
/** The motion blocks the rig wrote, read through the guard so a mistyped block fails here first. */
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
const FIXED_PAGES: Readonly<Record<string, string>> = {
  "/css-loop": CSS_LOOP,
  "/raf-paint": RAF_PAINT,
  "/canvas-still": CANVAS_STILL,
  "/canvas-changes": CANVAS_CHANGES,
  "/canvas-flat": CANVAS_FLAT,
  "/never": movingPage(),
  "/wide": WIDE_PAGE,
  "/table": TABLE_PAGE,
  "/prescript": prescriptPage(),
  "/no-ring": NO_RING,
  "/box-shadow-ring": BOX_SHADOW_RING,
  "/trapped": TRAPPED,
};
function pageFor(path: string, requests: number): string {
  if (path === "/never") return movingPage();
  const fixed = FIXED_PAGES[path];
  if (fixed !== undefined) return fixed;
  return path === "/flip" ? flipPage(requests) : PAGE('<div class="box"></div>');
}
function serve(): Promise<string> {
  let requests = 0;
  const server = createServer((request, response) => {
    requests += 1;
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(pageFor(request.url ?? "/", requests));
  });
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
interface Run {
  readonly report: string;
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}
/** Serves the fixtures, writes the request and spawns the driver asynchronously, so the server keeps answering. */
async function drive(cells: readonly Cell[]): Promise<Run> {
  const origin = await serve();
  const dir = project();
  const context = contextFor(dir);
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
    expect(noRing.elements.map((element) => element.selector)).toEqual(["a#one", "button"]);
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
  it("watches a 2 s window under reduce: a CSS loop, a rAF paint and a changing canvas refuse, a still canvas passes, a flat one is not evaluated", async () => {
    const run = await drive(MOTION_CELLS);
    expect(run.code, run.stderr).toBe(0);
    const report: unknown = JSON.parse(readFileSync(run.report, "utf8"));
    expect(isMotionReport(report)).toBe(true);
    const blocks = motionBlocks(report);
    const judged = blocks.map(judgeBlock);
    expect(judged.map((one) => one.verdict)).toEqual([
      "refuse",
      "refuse",
      "refuse",
      "pass",
      "not-evaluated",
    ]);
    // The CSS loop runs, the rAF loop paints, and the canvas repaints: each finding names its cause.
    expect(messageOf(judgeBlock(blockAt(blocks, 0)))).toContain("with reduce emulated");
    expect(messageOf(judgeBlock(blockAt(blocks, 1)))).toContain("requestAnimationFrame");
    expect(messageOf(judgeBlock(blockAt(blocks, 2)))).toContain("webgl");
    // Every canvas finding records the backend, and the changing canvas had painted before it moved.
    const changing = mediaAt(blocks, 2);
    expect(changing.backend).toBe("webgl");
    expect(changing.painted).toBe(true);
    expect(changing.changed).toBe(true);
    // A still painted canvas changes nothing, and its frame holds more than one colour.
    const still = mediaAt(blocks, 3);
    expect(still.painted).toBe(true);
    expect(still.changed).toBe(false);
    expect(noteOf(judgeBlock(blockAt(blocks, 3)))).toContain("painted, still");
    // The flat canvas ran a loop and painted nothing: never painted, so never a pass.
    expect(mediaAt(blocks, 4).painted).toBe(false);
    expect(reasonOf(judgeBlock(blockAt(blocks, 4)))).toContain("never painted");
  }, 240_000);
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
