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
type Expected = "pass" | "refuse" | "not-evaluated";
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

/** One plant's reading in words, empty when it is what it must be. */
function misread([route, , expected]: Plant, cell: MotionCell | undefined): readonly string[] {
  if (cell === undefined) return [`${route}: no cell`];
  const reading = judgeMotion({ version: 1, cells: [cell] });
  if (reading.verdict === expected) return [];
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
  ["gl-run-to-700", page(CANVAS + script(GL) + after(0, runTo(700))), "refuse"],
  ["c2d-run-to-700", page(CANVAS + script(D2) + after(0, runTo(700))), "refuse"],
  ["gl-run-to-1250", page(CANVAS + script(GL) + after(0, runTo(1250))), "refuse"],
  ["c2d-run-to-1250", page(CANVAS + script(D2) + after(0, runTo(1250))), "refuse"],
  ["gl-first-paint-late", page(CANVAS + script(GL) + after(LATE, "paint(0);")), "refuse"],
  ["c2d-first-paint-late", page(CANVAS + script(D2) + after(LATE, "paint(0);")), "refuse"],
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

describe.skipIf(insideStryker)("a canvas is judged as a page region is", () => {
  it("passes a first paint in the first step, and refuses a late one, a change in the last steps, or a restart", async () => {
    const { cells } = await drive(CANVAS_PLANTS);
    expect(wrong(CANVAS_PLANTS, cells)).toEqual([]);
  }, 300_000);
});
