import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { realExec } from "../../gate/exec.ts";
import { cfg, tempProject } from "../../gate/testkit.ts";
import type { LayerContext } from "../../gate/types.ts";
import { judgeMotion, type MotionReading } from "../motion/judge.ts";
import { isReport } from "../motion/report.ts";
import type { MotionCell } from "../motion/types.ts";
import { driverRequest, writeRequest } from "./request.ts";

/**
 * The motion window's caret rules (WEB_TOPS.md section 7) through the real rig in Chromium: the sheet it adopts once
 * for the window, and how the caret of a focused field is read as the page styles it. The canvas and video verdicts
 * are in canvas-drive.test.ts and video-drive.test.ts. Each file carries the same harness, so no module under `src/`
 * is added for tests to import and the mutation layer never meets one.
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

describe.skipIf(insideStryker || scopeCoverage)("the motion window leaves the page alone", () => {
  it("adopts the caret sheet once for the whole window, not around each screenshot", async () => {
    const plants: readonly Plant[] = [["sheet-writes", SHEET_WRITES, "pass"]];
    const { cells, beacons } = await drive(plants);
    expect(wrong(plants, cells).join("\n")).toBe("");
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
  // The page's own transition fading a visible caret away is a caret that blinks for as long as it runs (QA's two).
  [
    "caret-fade-4s-from-load",
    page(
      FIELD("autofocus") +
        script(
          `getComputedStyle(${BY_ID("f")}).caretColor; ${BY_ID("f")}.style.caretColor = "transparent";`,
        ),
      "<style>input { caret-color: red; transition: caret-color 4s }</style>",
    ),
    "not-pass",
  ],
  [
    "caret-fade-60s-from-load",
    page(
      FIELD("autofocus") +
        script(
          `getComputedStyle(${BY_ID("f")}).caretColor; ${BY_ID("f")}.style.caretColor = "transparent";`,
        ),
      "<style>input { caret-color: red; transition: caret-color 60s }</style>",
    ),
    "not-pass",
  ],
  // A transition of the page's whose every colour is invisible shows nothing, and the rig leaves it alone.
  [
    "caret-transparent-to-transparent",
    page(
      FIELD("autofocus") + after(0, `${BY_ID("f")}.style.caretColor = "rgba(255, 0, 0, 0)";`),
      "<style>input { caret-color: transparent; transition: caret-color 3s }</style>",
    ),
    "pass",
  ],
  // The page hides a visible caret with a transition after the sheet is on, so no transition starts under it; it
  // still counts for the transition's declared duration and delay (QA's deferred fade).
  [
    "caret-fade-deferred",
    page(
      FIELD("autofocus") + after(0, `${BY_ID("f")}.className = "fade";`),
      "<style>input { caret-color: red; transition: caret-color 4s } input.fade { caret-color: transparent }</style>",
    ),
    "not-pass",
  ],
  [
    "caret-fade-deferred-300",
    page(
      FIELD("autofocus") + after(300, `${BY_ID("f")}.className = "fade";`),
      "<style>input { caret-color: red; transition: caret-color 4s } input.fade { caret-color: transparent }</style>",
    ),
    "not-pass",
  ],
  // No transition declared: a caret seen and then hidden at once stops blinking, as it should.
  [
    "caret-hidden-after-visible",
    page(FIELD("autofocus") + after(300, `${BY_ID("f")}.style.caretColor = "transparent";`)),
    "pass",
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

describe.skipIf(insideStryker || scopeCoverage)("the caret is read as the page styles it", () => {
  it("is not-evaluated when the cascade brings one by a way no write names, and a hidden one stays a pass", async () => {
    const { cells } = await drive(CARET_PLANTS);
    expect(wrong(CARET_PLANTS, cells).join("\n")).toBe("");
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
    expect(wrong(plants, cells).join("\n")).toBe("");
    expect(cells.map((cell) => cell.motion?.pageChanged)).toEqual([false, false, false]);
  }, 300_000);
});
