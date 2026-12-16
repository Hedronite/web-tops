import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isReport as isContrastReport } from "../contrast/report.ts";
import type { ContrastFacts } from "../contrast/types.ts";
import { REAL_TOOL_TIMEOUT } from "../../gate/test-support-timeouts.ts";
import { realExec } from "../../gate/exec.ts";
import { cfg, tempProject } from "../../gate/testkit.ts";
import type { LayerContext } from "../../gate/types.ts";
import { axeOptions, toolPackages, viewport } from "../axe/options.ts";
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

const THEME_RESET =
  '<!doctype html><html data-preset="rose"><head><script>document.documentElement.setAttribute("data-preset","neutral");</script>' +
  '<style>[data-preset="rose"] .mark { color: rgb(200, 0, 0); } [data-preset="neutral"] .mark { color: rgb(0, 160, 0); }' +
  '</style></head><body><p class="mark">x</p></body></html>';

const RING_SELECT =
  "<!doctype html><html><head><style>body { margin: 0; background: #fff; } #hdr { background: #ede7e1; outline: 2px solid rgb(86, 148, 159); outline-offset: 0; }</style></head>" +
  '<body><select id="hdr"><option>one</option></select></body></html>';

const DECOR_BORDER =
  "<!doctype html><html><head><style>body { margin: 0; background: #fff; } .rule { border-bottom: 1px solid #ccc; height: 4px; } #btn { border: 2px solid #111; background: #fff; font-size: 16px; }</style></head>" +
  '<body><div class="rule"></div><button id="btn">Send</button><input id="field" value="x" style="border:0;border-bottom:1px solid #111;font-size:16px"></body></html>';

const PAGES: Readonly<Record<string, string>> = {
  "/theme-reset": THEME_RESET,
  "/ring-select": RING_SELECT,
  "/decor": DECOR_BORDER,
};

function serve(): Promise<string> {
  const server = createServer((request, response) => {
    const path = request.url ?? "/";
    const body = PAGES[path];
    if (body === undefined) {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(body);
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
  mkdirSync(join(temp.dir, "node_modules"), { recursive: true });
  for (const name of Object.values(toolPackages())) {
    mkdirSync(dirname(join(temp.dir, "node_modules", name)), { recursive: true });
    symlinkSync(join(KIT, "node_modules", name), join(temp.dir, "node_modules", name));
  }
  return temp.dir;
}

function contextFor(dir: string): LayerContext {
  return {
    cwd: dir,
    config: cfg({
      class: "web-app",
      themes: { mechanism: "attribute", name: "data-preset", schemes: ["rose", "neutral"] },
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
  readonly stderr: string;
}

async function drive(cells: readonly Cell[], env: NodeJS.ProcessEnv = process.env): Promise<Run> {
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
      env,
      timeoutMs: 180_000,
    },
  );
  return { report, code: result.code, stderr: result.stderr };
}

function contrastOf(path: string): ContrastFacts {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isContrastReport(parsed)) throw new Error("not a contrast report");
  const first = parsed.cells[0];
  if (first?.contrast === undefined) throw new Error("no contrast");
  return first.contrast;
}

function serveHtml(body: string): Promise<string> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(body);
  });
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      resolve(`http://127.0.0.1:${String(port)}/`);
    });
  });
}

interface AxeViolation {
  readonly id: string;
  readonly nodes: readonly { readonly target: unknown }[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isAxeViolation = (value: unknown): value is AxeViolation =>
  isRecord(value) && typeof value["id"] === "string" && Array.isArray(value["nodes"]);

function firstPage(stdout: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(stdout);
  if (!Array.isArray(parsed) || parsed.length === 0) throw new Error("no axe pages");
  const first: unknown = parsed[0];
  if (!isRecord(first)) throw new Error("bad axe page");
  return first;
}

function violationsOf(stdout: string): readonly AxeViolation[] {
  const raw = firstPage(stdout)["violations"];
  if (!Array.isArray(raw)) throw new Error("no violations array");
  return raw.filter(isAxeViolation);
}

async function axePage(html: string): Promise<readonly AxeViolation[]> {
  const origin = await serveHtml(html);
  const dir = project();
  const context = contextFor(dir);
  const axeDir = join(context.outDir, "axe");
  mkdirSync(axeDir, { recursive: true });
  const requestPath = join(axeDir, "request.json");
  writeFileSync(
    requestPath,
    JSON.stringify({
      cwd: dir,
      tools: toolPackages(),
      options: axeOptions(),
      viewport: viewport(),
      urls: [origin],
    }),
  );
  const env = process.env;
  const result = await realExec(
    process.execPath,
    [join(KIT, "src/layers/axe/drive.mjs"), requestPath],
    {
      cwd: dir,
      env,
      timeoutMs: 180_000,
    },
  );
  expect(result.code, result.stderr).toBe(0);
  return violationsOf(result.stdout);
}

const targetHits = (violations: readonly AxeViolation[], id: string): number =>
  violations.filter((one) => one.id === id).flatMap((one) => one.nodes).length;

describe.skipIf(insideStryker || scopeCoverage)("G7 parity in the render driver", () => {
  it("launches Chromium with WEBTOPS_CHROMIUM_ARGS when the variable is set", async () => {
    const run = await drive([{ route: "/decor", width: 640, height: 480, reducedMotion: false }], {
      ...process.env,
      WEBTOPS_CHROMIUM_ARGS: "--disable-blink-features=AutomationControlled",
    });
    expect(run.code, run.stderr).toBe(0);
  }, 120_000);

  it("re-applies the matrix theme after a SPA overwrites the preset from script", async () => {
    const run = await drive([
      {
        route: "/theme-reset",
        width: 640,
        height: 480,
        reducedMotion: false,
        theme: { mechanism: "attribute", name: "data-preset", scheme: "rose" },
      },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const block = contrastOf(run.report);
    const pair = block.pairs.find((one) => one.selector === "p.mark");
    expect(pair?.foreground).toBe("rgb(200, 0, 0)");
  }, 120_000);

  it("emits parent and element ring pairs when outline-offset is zero and the control paints a background", async () => {
    const run = await drive([
      { route: "/ring-select", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const block = contrastOf(run.report);
    const rings = block.pairs.filter((one) => one.kind === "ring" && one.selector === "select#hdr");
    expect(rings).toHaveLength(2);
    expect(new Set(rings.map((one) => one.background))).toHaveLength(2);
  }, 120_000);

  it("skips decorative borders on non-interactive elements but keeps control UI boundaries", async () => {
    const run = await drive([{ route: "/decor", width: 640, height: 480, reducedMotion: false }]);
    expect(run.code, run.stderr).toBe(0);
    const block = contrastOf(run.report);
    expect(
      block.pairs.some((one) => one.kind === "ui" && one.selector.startsWith("div.rule")),
    ).toBe(false);
    expect(block.pairs.some((one) => one.kind === "ui" && one.selector === "button#btn")).toBe(
      true,
    );
    expect(block.pairs.some((one) => one.kind === "ui" && one.selector === "input#field")).toBe(
      true,
    );
  }, 120_000);

  it(
    "measures ring contrast against the parent background when outline-offset is positive",
    async () => {
      const positive =
        '<!doctype html><html><head><style>body{margin:0;background:#fff}button{background:#111;color:#fff;outline:2px solid #fff;outline-offset:4px}</style></head><body><button id="b">Go</button></body></html>';
      const server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(positive);
      });
      servers.push(server);
      const origin = await new Promise<string>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
          const address = server.address();
          const port = typeof address === "object" && address !== null ? address.port : 0;
          resolve(`http://127.0.0.1:${String(port)}/`);
        });
      });
      const dir = project();
      const context = contextFor(dir);
      const report = join(context.outDir, "rendered", "report.json");
      const request = writeRequest(
        context,
        driverRequest(
          context,
          origin,
          [{ route: "/", width: 640, height: 480, reducedMotion: false }],
          settle,
          report,
        ),
      );
      const result = await realExec(
        process.execPath,
        [join(import.meta.dirname, "drive.mjs"), request],
        {
          cwd: dir,
          env: process.env,
          timeoutMs: 180_000,
        },
      );
      expect(result.code, result.stderr).toBe(0);
      const block = contrastOf(report);
      const rings = block.pairs.filter(
        (one) => one.kind === "ring" && one.selector.startsWith("button#b"),
      );
      expect(rings).toHaveLength(1);
      expect(rings[0]?.selector).toBe("button#b");
    },
    REAL_TOOL_TIMEOUT,
  );

  it("refuses an isolated checkbox whose wrapping label is only 20×20 CSS px", async () => {
    const violations = await axePage(
      '<!doctype html><html><body style="margin:0">' +
        '<label id="wrap" style="display:inline-block;width:20px;height:20px">' +
        '<input type="checkbox" id="alone"></label></body></html>',
    );
    expect(targetHits(violations, "target-size")).toBeGreaterThan(0);
  }, 120_000);

  it("accepts an isolated checkbox whose wrapping label is 24×24 CSS px", async () => {
    const violations = await axePage(
      '<!doctype html><html><body style="margin:0">' +
        '<label id="wrap" style="display:inline-block;width:24px;height:24px">' +
        '<input type="checkbox" id="alone"></label></body></html>',
    );
    expect(targetHits(violations, "target-size")).toBe(0);
  }, 120_000);
});
