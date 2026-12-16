import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { realExec } from "../../gate/exec.ts";
import { cfg, tempProject } from "../../gate/testkit.ts";
import type { LayerContext } from "../../gate/types.ts";
import { judgeMotion, type MotionReading } from "../motion/judge.ts";
import { isReport } from "../motion/report.ts";
import type { MotionCell } from "../motion/types.ts";
import { driverRequest, writeRequest } from "./request.ts";

/**
 * How the motion window judges a canvas (WEB_TOPS.md section 7), through the real rig in Chromium: one change, early,
 * and only when the canvas's own draw made it. The caret and video rules are in window-drive.test.ts and
 * video-drive.test.ts. Each file carries the same harness, so no module under `src/` is added for tests to import and
 * the mutation layer never meets one.
 */

/** The temporary projects one batch made, removed when its render is done. */
const written: (() => void)[] = [];

const KIT = resolve(import.meta.dirname, "../../..");
/** A browser run proves the rig; it kills no mutant a stand-in does and is too slow to repeat (R112). */
const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;
const scopeCoverage = process.env["WEBTOPS_SCOPE_COVERAGE"] !== undefined;
const servers: Server[] = [];
afterAll(() => {
  for (const server of servers.splice(0)) server.close();
});

const page = (body: string, head = ""): string =>
  `<!doctype html><html><head><meta charset="utf-8">${head}</head><body style="margin:20px">${body}</body></html>`;
const script = (code: string): string => `<script>${code}</script>`;

/**
 * Runs `code` just after the rig's read of this canvas that follows the n-th screenshot, so the change is first seen
 * at step n, whatever the host's speed. The rig reads a watched canvas's own state once per sample, and the page wraps
 * that read: a plant plants its change on the window's steps, not on a wall clock.
 */
const atStep = (step: number, code: string): string =>
  script(`(() => {
  const read = globalThis.__webtopsCanvasState;
  let reads = 0;
  globalThis.__webtopsCanvasState = (node) => {
    reads += 1;
    if (reads === ${String(step + 1)}) { ${code} }
    return read(node);
  };
})();`);

/** Draws every frame until the read after the n-th screenshot: work that goes on into the third step and beyond. */
const drawUntil = (call: string, step: number): string =>
  script(`(() => {
  const read = globalThis.__webtopsCanvasState;
  let reads = 0;
  let tick = 0;
  let stop = false;
  const go = () => {
    ${call};
    tick += 1;
    if (!stop) requestAnimationFrame(go);
  };
  globalThis.__webtopsCanvasState = (node) => {
    reads += 1;
    if (reads === ${String(step + 2)}) stop = true;
    return read(node);
  };
  go();
})();`);

/** A plant: its route, its page, and the verdict the reader must give. */
type Expected = "pass" | "refuse" | "not-evaluated" | "not-pass";
type Plant = readonly [route: string, html: string, expected: Expected];

interface Served {
  readonly origin: string;
}

async function serve(plants: readonly Plant[]): Promise<Served> {
  const pages = new Map(plants.map(([route, html]) => [`/${route}`, html]));
  const server = createServer((request, response) => {
    const found = pages.get(request.url ?? "/") ?? "<!doctype html><title>still</title>";
    response.writeHead(200, { "content-type": "text/html" }).end(found);
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return { origin: `http://127.0.0.1:${String(port)}` };
}

function project(): string {
  const temp = tempProject();
  written.push(temp.cleanup);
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
      written.push(() => void close());
    },
  };
}

/** Drives one batch of plants through the rig and answers each one's reading. */
async function drive(plants: readonly Plant[]): Promise<readonly MotionCell[]> {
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
  return parsed.cells;
}

/** What a verdict must be: the one wanted, or for `not-pass` anything but a pass. */
const meets = (expected: Expected, verdict: string): boolean =>
  expected === "not-pass" ? verdict !== "pass" : verdict === expected;

/** Why a reading is not a pass: the reason of a not-evaluated, the findings of a refusal. */
function whyOf(reading: MotionReading): string {
  if (reading.verdict === "not-evaluated") return reading.reason;
  return reading.verdict === "refuse" ? reading.findings.map((f) => f.message).join("; ") : "";
}

/** One plant's reading in words, empty when it is what it must be. */
function misread([route, , expected]: Plant, cell: MotionCell | undefined): readonly string[] {
  if (cell === undefined) return [`${route}: no cell`];
  const reading = judgeMotion({ version: 1, cells: [cell] });
  if (meets(expected, reading.verdict)) return [];
  return [`${route}: ${reading.verdict} (wanted ${expected}) ${whyOf(reading)}`];
}

/** Every plant's reading against what it must be, batch by batch, in plant order. */
const wrong = (plants: readonly Plant[], cells: readonly MotionCell[]): readonly string[] =>
  plants.flatMap((plant, at) => misread(plant, cells[at]));

/**
 * One batch of plants, rendered by one browser: no plant's steps wait on another render, which matters on a runner
 * whose software WebGL leaves one CPU per browser. A failure names the plant, its verdict and its reason.
 */
async function check(plants: readonly Plant[]): Promise<readonly string[]> {
  try {
    return wrong(plants, await drive(plants));
  } finally {
    for (const cleanup of written.splice(0)) cleanup();
  }
}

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
const CONTINUES =
  "let n = 0; const go = () => { paint(Math.floor(n / 2)); n += 1; requestAnimationFrame(go); }; go();";
const SAME = "const go = () => { paint(0); requestAnimationFrame(go); }; go();";

/** A canvas drawn once, under a cover that a class turns on. */
const OVER = `<div style="position:relative;width:120px;height:80px">${CANVAS}<div id="cover"></div></div>`;
const COVER_CSS =
  "<style>#cover { position: absolute; inset: 0 } #cover.on::after { content: ''; position: absolute; inset: 0; background: #c00 }</style>";
const FILTER_ON = 'document.getElementById("loop").style.filter = "invert(1)";';
const COVER_ON = 'document.getElementById("cover").className = "on";';

const CANVAS_PLANTS: readonly Plant[] = [
  // A first paint, or a first frame one step later: one change, early, made by the canvas's own draw.
  ["gl-first-paint-step-1", page(CANVAS + script(GL) + atStep(1, "paint(0);")), "pass"],
  ["c2d-first-paint-step-1", page(CANVAS + script(D2) + atStep(1, "paint(0);")), "pass"],
  // One change, first seen at the second step: the load that delays a first frame is still a first paint.
  ["gl-first-frame-step-2", page(CANVAS + script(GL) + atStep(2, "paint(0);")), "pass"],
  ["c2d-first-frame-step-2", page(CANVAS + script(D2) + atStep(2, "paint(0);")), "pass"],
  // One change first seen at the third step or later is not a first paint: the page was not settled.
  ["gl-change-step-3", page(CANVAS + script(GL) + atStep(3, "paint(0);")), "refuse"],
  ["c2d-change-step-3", page(CANVAS + script(D2) + atStep(3, "paint(0);")), "refuse"],
  ["gl-change-step-4", page(CANVAS + script(GL) + atStep(4, "paint(0);")), "refuse"],
  ["gl-change-step-6", page(CANVAS + script(GL) + atStep(6, "paint(0);")), "refuse"],
  // A picture and back is two changes, and so are two pictures.
  [
    "gl-change-and-back",
    page(
      CANVAS +
        script(GL) +
        atStep(1, "paint(0);") +
        atStep(2, "paint(1);") +
        atStep(3, "paint(0);"),
    ),
    "refuse",
  ],
  [
    "gl-two-pictures",
    page(CANVAS + script(GL) + atStep(1, "paint(0);") + atStep(2, "paint(1);")),
    "refuse",
  ],
  [
    "c2d-two-pictures",
    page(CANVAS + script(D2) + atStep(1, "paint(0);") + atStep(2, "paint(1);")),
    "refuse",
  ],
  // Motion from the window's opening that stops: an intro is motion.
  ["gl-run-into-step-3", page(CANVAS + script(GL) + drawUntil("paint(tick % 2)", 3)), "not-pass"],
  ["c2d-run-into-step-3", page(CANVAS + script(D2) + drawUntil("paint(tick % 2)", 3)), "not-pass"],
  ["gl-run-into-step-6", page(CANVAS + script(GL) + drawUntil("paint(tick % 2)", 6)), "not-pass"],
  ["c2d-run-into-step-6", page(CANVAS + script(D2) + drawUntil("paint(tick % 2)", 6)), "not-pass"],
  // A first paint in the last four steps refuses, whatever it is.
  ["gl-first-paint-step-8", page(CANVAS + script(GL) + atStep(8, "paint(0);")), "refuse"],
  ["c2d-first-paint-step-8", page(CANVAS + script(D2) + atStep(8, "paint(0);")), "refuse"],
  // The same frame redrawn into the third step and on: drawing after the second step, whatever the pixels do.
  ["gl-same-into-step-6", page(CANVAS + script(GL) + drawUntil("paint(0)", 6)), "not-evaluated"],
  // A static canvas, and a change over it that is not the canvas's own: judged as a page region is.
  [
    "canvas-css-filter-step-1",
    page(CANVAS + script(D2 + "; paint(0);") + atStep(1, FILTER_ON)),
    "pass",
  ],
  [
    "canvas-css-filter-step-2",
    page(CANVAS + script(D2 + "; paint(0);") + atStep(2, FILTER_ON)),
    "refuse",
  ],
  [
    "overlay-over-canvas-step-1",
    page(OVER + script(D2 + "; paint(0);") + atStep(1, COVER_ON), COVER_CSS),
    "pass",
  ],
  [
    "overlay-over-canvas-step-2",
    page(OVER + script(D2 + "; paint(0);") + atStep(2, COVER_ON), COVER_CSS),
    "refuse",
  ],
  // A fade on the canvas box, with no draw of its own: slow enough that no runner samples it finished at step 1, so
  // it refuses on the pixels it moves or is not-evaluated by the transition it starts, and never passes.
  [
    "canvas-opacity-fade",
    page(
      CANVAS +
        script(D2 + "; paint(0);") +
        atStep(
          1,
          'const c = document.getElementById("loop"); c.style.transition = "opacity 1200ms"; c.style.opacity = "0.2";',
        ),
    ),
    "not-pass",
  ],
  // The same two steps without a clock: a second opacity change is planted at step 2.
  [
    "canvas-opacity-two-steps",
    page(
      CANVAS +
        script(D2 + "; paint(0);") +
        atStep(1, 'const c = document.getElementById("loop"); c.style.opacity = "0.6";') +
        atStep(2, 'const c = document.getElementById("loop"); c.style.opacity = "0.2";'),
    ),
    "refuse",
  ],
  [
    "gl-paint-then-toggle",
    page(CANVAS + script(GL) + atStep(1, `paint(0); ${CONTINUES}`)),
    "refuse",
  ],
  [
    "c2d-paint-then-toggle",
    page(CANVAS + script(D2) + atStep(1, `paint(0); ${CONTINUES}`)),
    "refuse",
  ],
  [
    "gl-paint-then-same",
    page(CANVAS + script(GL) + atStep(1, `paint(0); ${SAME}`)),
    "not-evaluated",
  ],
  // A one-colour clear is still never painted, whenever it comes.
  [
    "gl-clear-once",
    page(
      CANVAS +
        script('const g = document.getElementById("loop").getContext("webgl2");') +
        atStep(1, "g.clearColor(0, 0, 1, 1); g.clear(g.COLOR_BUFFER_BIT);"),
    ),
    "not-evaluated",
  ],
  // A canvas out of view is read by its own frames.
  ["gl-far-first-paint", page(FAR + script(GL) + atStep(1, "paint(0);")), "pass"],
  ["gl-far-continues", page(FAR + script(GL) + atStep(1, `paint(0); ${CONTINUES}`)), "refuse"],
  ["c2d-far-first-paint", page(FAR + script(D2) + atStep(1, "paint(0);")), "pass"],
  ["c2d-far-continues", page(FAR + script(D2) + atStep(1, `paint(0); ${CONTINUES}`)), "refuse"],
];

/** The plants whose page draws with WebGL, and the rest: a 2D canvas, or a change over a canvas. */
const GL_PLANTS = CANVAS_PLANTS.filter(([, html]) => html.includes(GL));
const C2D_PLANTS = CANVAS_PLANTS.filter(([, html]) => !html.includes(GL));
describe.skipIf(insideStryker || scopeCoverage)("a canvas is judged as a page region is", () => {
  it("passes one early change of its own, and refuses a late one, a second change, or a change in the last steps", async () => {
    expect((await check(GL_PLANTS)).join("\n")).toBe("");
  }, 300_000);
  it("judges a 2D canvas, and a change over one that is not its own, as a page region is", async () => {
    expect((await check(C2D_PLANTS)).join("\n")).toBe("");
  }, 300_000);
});
