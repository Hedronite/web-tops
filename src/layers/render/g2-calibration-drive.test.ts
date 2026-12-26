import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isReport as isContrastReport } from "../contrast/report.ts";
import { judgeFocus } from "../focus/judge.ts";
import { isReport as isFocusReport } from "../focus/report.ts";
import { realExec } from "../../gate/exec.ts";
import { cfg, tempProject } from "../../gate/testkit.ts";
import type { LayerContext } from "../../gate/types.ts";
import { driverRequest, writeRequest } from "./request.ts";
import type { Cell, SettleSettings } from "./types.ts";

const KIT = resolve(import.meta.dirname, "../../..");
const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;
const scopeCoverage = process.env["WEBTOPS_SCOPE_COVERAGE"] !== undefined;
const settle: SettleSettings = { quietMs: 40, stableSamples: 2, sampleMs: 20, timeoutMs: 2500 };
const made: (() => void)[] = [];
const servers: Server[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const cleanup of made.splice(0)) cleanup();
});

const STATIC_PAGE =
  "<!doctype html><html><head><style>body { margin: 0; background: #fff; color: #111; }</style></head><body><main><h1>Hello</h1><p>Static copy only.</p></main></body></html>";

const HAIRLINE_PAGE =
  '<!doctype html><html><head><style>:root { --edge: #cccccc; --bg: #ffffff; --fg: #111111; } body { margin: 0; background: var(--bg); color: var(--fg); } a.card { display: block; border: 0; border-bottom: 1px solid var(--edge); padding: 8px; } button#btn { border: 1px solid var(--edge); background: var(--bg); color: var(--fg); } input#field { border: 0; border-bottom: 1px solid var(--edge); background: var(--bg); color: var(--fg); } button#hidden-btn { display: none; border: 2px solid var(--edge); }</style></head><body><a class="card" href="#x">Card link</a><button id="btn">Go</button><input id="field" value="ok"><button id="hidden-btn">Hidden</button></body></html>';

const PAGES: Readonly<Record<string, string>> = {
  "/static": STATIC_PAGE,
  "/hairline": HAIRLINE_PAGE,
};

function serve(): Promise<string> {
  const server = createServer((req, res) => {
    const body = PAGES[req.url ?? "/"] ?? STATIC_PAGE;
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(body);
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

async function runDriver(route: string, tokens: readonly string[] = []): Promise<unknown> {
  const origin = await serve();
  const dir = project();
  const context = contextFor(dir, tokens);
  const report = join(context.outDir, "render-report.json");
  const cells: readonly Cell[] = [{ route, width: 1280, height: 900, reducedMotion: false }];
  const request = writeRequest(context, driverRequest(context, origin, cells, settle, report));
  const result = await realExec("node", [join(import.meta.dirname, "drive.mjs"), request], {
    cwd: dir,
    env: process.env,
    timeoutMs: 60_000,
  });
  if (result.code !== 0) throw new Error(`driver exited ${String(result.code)}: ${result.stderr}`);
  return JSON.parse(readFileSync(report, "utf8"));
}

function contrastReportOf(raw: unknown) {
  if (!isContrastReport(raw)) throw new Error("not a contrast report");
  return raw;
}

function firstContrastPairs(raw: unknown) {
  const cell = contrastReportOf(raw).cells[0];
  return cell?.contrast?.pairs ?? [];
}

function uiSelectorsOf(raw: unknown): readonly string[] {
  return firstContrastPairs(raw)
    .filter((pair) => pair.kind === "ui")
    .map((pair) => pair.selector);
}

function firstFocusOf(raw: unknown) {
  if (!isFocusReport(raw)) throw new Error("not a focus report");
  const cell = raw.cells[0];
  if (cell?.focus === undefined) throw new Error("missing focus block");
  return { report: raw, focus: cell.focus };
}

function expectHairlineUi(selectors: readonly string[]): void {
  expect(selectors).not.toContain("a.card");
  expect(selectors).not.toContain("button#hidden-btn");
  expect(selectors).toContain("button#btn");
  expect(selectors).toContain("input#field");
}

describe.skipIf(insideStryker || scopeCoverage)(
  "G2 W-45 static page and W-42 hairline calibration in real Chromium",
  () => {
    it("records interactiveCount: 0 on a static page and passes W-45 vacuously", async () => {
      const { report, focus } = firstFocusOf(await runDriver("/static"));
      expect(focus.first).toBeNull();
      expect(focus.interactiveCount).toBe(0);
      expect(judgeFocus(report)).toEqual({
        verdict: "pass",
        findings: [],
        note: "no keyboard-reachable controls on page",
      });
    }, 60_000);

    it("exempts single-side <=1px hairlines on non-form links while keeping buttons, inputs, and visibility parity", async () => {
      expectHairlineUi(uiSelectorsOf(await runDriver("/hairline")));
      expectHairlineUi(uiSelectorsOf(await runDriver("/hairline", ["--edge", "--bg", "--fg"])));
    }, 90_000);
  },
);
