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
 * Focus inside a closed shadow root (WEB_TOPS.md section 7): the init script keeps every root the page attaches, so
 * the window reads the caret of a field inside a closed root as it reads an open one, and the sheet hides it. Each
 * file carries the same harness, so no module under `src/` is added for tests to import and the mutation layer never
 * meets one.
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
  readonly beacons: readonly string[];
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
const meets = (expected: Expected, verdict: string): boolean =>
  expected === "not-pass" ? verdict !== "pass" : verdict === expected;
function whyOf(cell: MotionCell): string {
  const reading = judgeMotion({ version: 1, cells: [cell] });
  if (reading.verdict === "not-evaluated") return reading.reason;
  return reading.verdict === "refuse" ? reading.findings.map((f) => f.message).join("; ") : "";
}
function misread([route, , expected]: Plant, cell: MotionCell | undefined): readonly string[] {
  if (cell === undefined) return [`${route}: no cell`];
  const reading = judgeMotion({ version: 1, cells: [cell] });
  if (meets(expected, reading.verdict)) return [];
  return [`${route}: ${reading.verdict} (wanted ${expected}) ${whyOf(cell)}`];
}
const wrong = (plants: readonly Plant[], cells: readonly MotionCell[]): string =>
  plants.flatMap((plant, at) => misread(plant, cells[at])).join("\n");
/**
 * Runs `code` the given time after the rig first writes `adoptedStyleSheets`, which it does once, as the window opens:
 * a paint planted 150 ms later lands in the first step, and one planted a second later lands mid-window, whatever the
 * speed of the host.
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
/** A closed shadow root on #host, its contents, and the root kept on the page so a later script can reach it. */
const closed = (inner: string, init = ""): string =>
  page(
    '<div id="host" tabindex="0"></div>' +
      script(
        `const host = document.getElementById("host");
const root = host.attachShadow({ mode: "closed"${init} });
root.innerHTML = ${JSON.stringify(inner)};
window.__root = root;
window.__host = host;
${init === "" ? "" : ""}`,
      ),
  );
const field = (attributes: string): string => `<input id="f" ${attributes}>`;
const focusField = script('window.__root.getElementById("f").focus();');
const focusHost = script("window.__host.focus();");
const STYLE = "<style>input { caret-color: transparent } .lit { caret-color: red }</style>";
const PLANTS: readonly Plant[] = [
  // A field inside a closed root shows its caret: the kept root names it, and the window never passes it.
  ["closed-caret", closed(field("")) + focusField, "not-evaluated"],
  ["closed-delegates", closed(field(""), ", delegatesFocus: true") + focusHost, "not-evaluated"],
  // A caret the page hides is not a blink, and a host whose root focused nothing is not a field either.
  ["closed-transparent", closed(field('style="caret-color: transparent"')) + focusField, "pass"],
  ["closed-host-still", closed("<div>still</div>") + focusHost, "pass"],
  // A caret hidden at the start and shown while the window runs blinks as an open root's does.
  [
    "closed-caret-late",
    closed(STYLE + field("")) +
      focusField +
      after(300, 'window.__root.getElementById("f").className = "lit";'),
    "not-evaluated",
  ],
  // The switching of the rig's own sheet starts no transition, so no pixel moves on a closed root either.
  [
    "closed-transition",
    closed(field('style="caret-color: red; transition: caret-color 2s"')) + focusField,
    "not-evaluated",
  ],
  // An open root inside a closed one gets the sheet too: a caret transition there moves no pixel.
  [
    "closed-open-caret",
    page(
      '<div id="host"></div>' +
        script(
          'const root = document.getElementById("host").attachShadow({ mode: "closed" }); root.innerHTML = \'<div id="open"></div>\'; const open = root.getElementById("open").attachShadow({ mode: "open" }); open.innerHTML = \'<input id="f" style="caret-color: red">\'; open.getElementById("f").focus();',
        ),
    ),
    "not-evaluated",
  ],
  // Controls outside a shadow root, and an open root's own, are unaffected.
  [
    "light-button",
    page("<button>ok</button>" + script("document.querySelector('button').focus();")),
    "pass",
  ],
  [
    "light-div",
    page('<div tabindex="0">ok</div>' + script("document.querySelector('div').focus();")),
    "pass",
  ],
  [
    "open-button",
    page(
      '<div id="h"></div>' +
        script(
          'const root = document.getElementById("h").attachShadow({ mode: "open" }); root.innerHTML = "<button>ok</button>"; root.querySelector("button").focus();',
        ),
    ),
    "pass",
  ],
  // The map stays in the init script's closure: the page's own `shadowRoot` is still null.
  [
    "closed-private",
    closed("<div>still</div>") +
      script('fetch("/beacon?private=" + String(window.__host.shadowRoot === null));'),
    "pass",
  ],
];
const cellAt = (cells: readonly MotionCell[], route: string): MotionCell => {
  const found = cells.find((one) => one.route === route);
  if (found === undefined) throw new Error(`no cell ${route}`);
  return found;
};
const reasonAt = (cells: readonly MotionCell[], route: string): string => {
  const reading = judgeMotion({ version: 1, cells: [cellAt(cells, route)] });
  return reading.verdict === "not-evaluated" ? reading.reason : reading.verdict;
};
describe.skipIf(insideStryker || scopeCoverage)(
  "a closed shadow root is read as an open one",
  () => {
    it("reads the caret inside a closed root, and never passes a shown one", async () => {
      const { cells, beacons } = await drive(PLANTS);
      expect(wrong(PLANTS, cells)).toBe("");
      // The kept root names the field, so the reason is the caret's blink, not a root the rig could not see into.
      expect(reasonAt(cells, "/closed-caret")).toContain("caret blinks");
      expect(reasonAt(cells, "/closed-delegates")).toContain("caret blinks");
      expect(reasonAt(cells, "/closed-caret-late")).toContain("caret blinks");
      // One answer from each of the two renders: the page's shadowRoot stayed null.
      expect(beacons.length).toBeGreaterThan(0);
      expect(beacons.every((one) => one === "private=true")).toBe(true);
      // The sheet's own switching moves no pixel on a closed root, nor in an open root nested inside one.
      expect(cellAt(cells, "/closed-transition").motion?.pageChanged).toBe(false);
      expect(cellAt(cells, "/closed-open-caret").motion?.pageChanged).toBe(false);
      expect(reasonAt(cells, "/closed-open-caret")).toContain("caret blinks");
    }, 300_000);
  },
);
