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

describe.skipIf(insideStryker)("the motion window leaves the page alone", () => {
  it("adopts the caret sheet once for the whole window, not around each screenshot", async () => {
    const plants: readonly Plant[] = [["sheet-writes", SHEET_WRITES, "pass"]];
    const { cells, beacons } = await drive(plants);
    expect(wrong(plants, cells)).toEqual([]);
    // One answer from each of the two renders, every one of them "no more writes after the first".
    expect(beacons).toEqual(["later=0", "later=0"]);
  }, 300_000);
});
