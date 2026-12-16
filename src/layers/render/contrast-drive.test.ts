import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { judgeContrast } from "../contrast/judge.ts";
import { isReport as isContrastReport } from "../contrast/report.ts";
import type { ContrastFacts } from "../contrast/types.ts";
import { realExec } from "../../gate/exec.ts";
import { cfg, tempProject } from "../../gate/testkit.ts";
import type { LayerContext } from "../../gate/types.ts";
import { driverRequest, writeRequest } from "./request.ts";
import type { Cell, SettleSettings } from "./types.ts";

const KIT = resolve(import.meta.dirname, "../../..");
/** A browser run proves the contrast trace; it kills no mutant a stand-in does and is too slow to repeat (R112). */
const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;
const scopeCoverage = process.env["WEBTOPS_SCOPE_COVERAGE"] !== undefined;
const settle: SettleSettings = { quietMs: 40, stableSamples: 2, sampleMs: 20, timeoutMs: 2500 };
const made: (() => void)[] = [];
const servers: Server[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const cleanup of made.splice(0)) cleanup();
});

/** A note that fails contrast in one scheme only: dark on white, but pale on white under sepia. */
const SCHEMED =
  '<!doctype html><html data-theme="light"><head><style>body { background: #fff; margin: 0; } .note { color: #111; font-size: 16px; } [data-theme="sepia"] .note { color: #bbb; }</style></head><body><p class="note">prices</p></body></html>';
/** A note whose background is a gradient: the trace cannot attribute what lies behind the text. */
const GRADIENT =
  '<!doctype html><html><head><style>body { margin: 0; } .hero { background: linear-gradient(#fff, #eee); } .note { color: #111; font-size: 16px; }</style></head><body><div class="hero"><p class="note">prices</p></div></body></html>';
/** A page under a policy that refuses injected styles, whose text is painted with two declared tokens. */
const CSP_TOKENS =
  '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="style-src \'self\'"><link rel="stylesheet" href="/csp.css"></head><body><p class="note">prices</p></body></html>';
const CSP_TOKENS_CSS =
  ":root { --ink: #111111; --paper: #ffffff; } body { background: var(--paper); margin: 0; } p { color: var(--ink); font-size: 16px; }";
/** Two translucent cards: black at 0.85 over white passes, white at 0.9 over black refuses. */
const TRANSLUCENT =
  '<!doctype html><html><head><style>body { margin: 0; background: #fff; } .ok { background: rgba(0, 0, 0, 0.85); } .bad { background: #000; } .bad .inner { background: rgba(255, 255, 255, 0.9); color: #fff; } p { font-size: 16px; margin: 0; } .ok p { color: #fff; }</style></head><body><div class="ok"><p class="on-dark">prices</p></div><div class="bad"><div class="inner"><p class="on-white">prices</p></div></div></body></html>';
/** A dark button with an outer outline and an input with a painted bottom border: a ring and a UI boundary. */
const RINGS =
  '<!doctype html><html><head><style>body { margin: 0; background: #fff; } button { background: #111; color: #fff; outline: 2px solid #fff; outline-offset: 2px; } input { border: 0; border-bottom: 1px solid #111; font-size: 16px; }</style></head><body><p>prices</p><button>Send</button><input id="field" value="x"></body></html>';
/** A translucent card over a default transparent canvas: white text must refuse near 1.6:1, not 21:1. */
const TRANSPARENT_CARD =
  '<!doctype html><html><head><style>body { margin: 0; } .card { background: rgba(0, 0, 0, 0.2); padding: 8px; } p { color: #fff; font-size: 16px; margin: 0; }</style></head><body><div class="card"><p>prices</p></div></body></html>';
/** Wide-gamut text over a translucent stack: composited rgb channels stay within sRGB. */
const WIDE_GAMUT_OVERLAY =
  '<!doctype html><html><head><style>body { margin: 0; } .card { background: rgba(0, 0, 0, 0.2); padding: 8px; } .note { color: oklch(0.95 0.35 145); font-size: 16px; margin: 0; }</style></head><body><div class="card"><p class="note">prices</p></div></body></html>';
/** One control whose text, border and focus ring each carry their own token attribution. */
const TOKEN_BUTTON =
  '<!doctype html><html><head><style>:root { --fg: #111111; --ring: #cccccc; } body { margin: 0; background: #fff; } #btn { color: var(--fg); border: 2px solid #ccc; background: transparent; font-size: 16px; } #btn:focus-visible { outline: 3px solid var(--ring); outline-offset: 2px; }</style></head><body><button id="btn">Send</button></body></html>';
/** A page whose paint cannot be attributed, beside text that never renders. */
const BLENDED =
  '<!doctype html><html><head><style>body { margin: 0; background: #fff; } .hero { background: #eee; background-blend-mode: multiply; } p { font-size: 16px; } .gone { display: none; }</style></head><body><div class="hero"><p class="note">prices</p></div><p class="gone">hidden prices</p><script>void 0;</script></body></html>';

/** The contrast block of the first cell a report carries, through the reader's own guard. */
function contrastFactsOf(report: unknown): ContrastFacts {
  if (!isContrastReport(report)) throw new Error("the report is not a contrast report");
  const first = report.cells[0];
  if (first?.contrast === undefined) throw new Error("no cell carried a contrast trace");
  return first.contrast;
}

/** Every numeric channel in an sRGB string the report carries stays inside the byte range. */
function srgbChannelsInRange(foreground: string): void {
  const channels = foreground.match(/\d+/gu) ?? [];
  channels.forEach((value) => {
    expect(Number(value)).toBeLessThanOrEqual(255);
  });
  expect(foreground).not.toContain("289");
}

/** The contrast reading of a report the rig wrote, through its own guard. */
function contrastOf(path: string): ReturnType<typeof judgeContrast> {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isContrastReport(parsed)) throw new Error("the report is not a contrast report");
  return judgeContrast(parsed);
}

const CONTRAST_PAGES: Readonly<Record<string, string>> = {
  "/schemed": SCHEMED,
  "/csp-tokens": CSP_TOKENS,
  "/translucent": TRANSLUCENT,
  "/rings": RINGS,
  "/blended": BLENDED,
  "/transparent-card": TRANSPARENT_CARD,
  "/wide-gamut-overlay": WIDE_GAMUT_OVERLAY,
  "/token-button": TOKEN_BUTTON,
  "/gradient": GRADIENT,
};

const CSS_ROUTES: Readonly<Record<string, string>> = { "/csp.css": CSP_TOKENS_CSS };

const typeOf = (path: string): string =>
  CSS_ROUTES[path] === undefined ? "text/html; charset=utf-8" : "text/css; charset=utf-8";

function pageFor(path: string): string {
  const known = CSS_ROUTES[path] ?? CONTRAST_PAGES[path];
  if (known === undefined) throw new Error(`unknown contrast route: ${path}`);
  return known;
}

function serve(): Promise<string> {
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": typeOf(request.url ?? "/") });
    response.end(pageFor(request.url ?? "/"));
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

interface Run {
  readonly report: string;
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Serves the fixtures, writes the request and spawns the driver asynchronously, so the server keeps answering. */
async function drive(cells: readonly Cell[], tokens: readonly string[] = []): Promise<Run> {
  const origin = await serve();
  const dir = project();
  const context = contextFor(dir, tokens);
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

describe.skipIf(insideStryker || scopeCoverage)("G6 contrast trace in the render driver", () => {
  it("traces tokens with an adopted sheet under a policy that refuses injected styles, and names them", async () => {
    const run = await drive(
      [{ route: "/csp-tokens", width: 640, height: 480, reducedMotion: false }],
      ["--ink", "--paper"],
    );
    expect(run.code, run.stderr).toBe(0);
    const parsed: unknown = JSON.parse(readFileSync(run.report, "utf8"));
    const block = contrastFactsOf(parsed);
    expect(block.mode).toBe("sentinel");
    const pair = block.pairs.find((one) => one.selector === "p.note");
    expect(pair?.token).toBe("--ink");
    expect(pair?.backgroundToken).toBe("--paper");
    expect(pair?.foreground).toBe("rgb(17, 17, 17)");
    expect(contrastOf(run.report).verdict).toBe("pass");
  }, 240_000);
  it("measures a translucent card over its real background: 0.85 over white passes, 0.9 over black refuses", async () => {
    const run = await drive([
      { route: "/translucent", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const judged = contrastOf(run.report);
    expect(judged.verdict).toBe("refuse");
    const message = judged.verdict === "refuse" ? (judged.findings[0]?.message ?? "") : "";
    expect(message).toContain("p.on-white");
    expect(message).toContain("rgb(230, 230, 230)");
  }, 240_000);
  it("reads an outer focus ring and a painted bottom border as their own pairs", async () => {
    const run = await drive([{ route: "/rings", width: 640, height: 480, reducedMotion: false }]);
    expect(run.code, run.stderr).toBe(0);
    const block = contrastFactsOf(JSON.parse(readFileSync(run.report, "utf8")));
    expect(block.pairs.some((one) => one.kind === "ring" && one.selector === "button")).toBe(true);
    expect(block.pairs.some((one) => one.kind === "ui" && one.selector === "input#field")).toBe(
      true,
    );
  }, 240_000);
  it("is not-evaluated on a blended paint, and never scans text that does not render", async () => {
    const run = await drive([{ route: "/blended", width: 640, height: 480, reducedMotion: false }]);
    expect(run.code, run.stderr).toBe(0);
    const parsed: unknown = JSON.parse(readFileSync(run.report, "utf8"));
    const block = contrastFactsOf(parsed);
    const reasons = block.unattributed.map((one) => one.reason).join(" ");
    expect(reasons).toContain("blend");
    expect(block.pairs.some((one) => one.selector.includes("gone"))).toBe(false);
  }, 240_000);
  it("measures the contrast trace per scheme, refuses the one pair that fails in one of three, and names the mode", async () => {
    const schemes = ["light", "dark", "sepia"];
    const run = await drive(
      schemes.map((scheme) => ({
        route: "/schemed",
        width: 640,
        height: 480,
        reducedMotion: false,
        theme: { mechanism: "attribute" as const, name: "data-theme", scheme },
      })),
    );
    expect(run.code, run.stderr).toBe(0);
    const judged = contrastOf(run.report);
    expect(judged.verdict).toBe("refuse");
    expect(judged.verdict === "refuse" ? judged.mode : "").toBe("render");
    const message = judged.findings[0]?.message ?? "";
    expect(message).toContain("sepia");
    expect(message).toContain("p.note");
  }, 240_000);
  it("is not-evaluated when a text sits on a gradient, naming the place", async () => {
    const run = await drive([
      { route: "/gradient", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const judged = contrastOf(run.report);
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain("gradient");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain("p.note");
  }, 240_000);
  it("refuses white text on a translucent card over a transparent canvas near 1.6:1, not 21:1", async () => {
    const run = await drive([
      { route: "/transparent-card", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const judged = contrastOf(run.report);
    expect(judged.verdict).toBe("refuse");
    const message = judged.verdict === "refuse" ? (judged.findings[0]?.message ?? "") : "";
    expect(message).toMatch(/1\.6/u);
    expect(message).not.toContain("21");
  }, 240_000);
  it("keeps wide-gamut colours over a translucent stack in valid sRGB channels", async () => {
    const run = await drive([
      { route: "/wide-gamut-overlay", width: 640, height: 480, reducedMotion: false },
    ]);
    expect(run.code, run.stderr).toBe(0);
    const block = contrastFactsOf(JSON.parse(readFileSync(run.report, "utf8")));
    const pair = block.pairs.find((one) => one.selector === "p.note" && one.kind === "text");
    expect(pair).toBeDefined();
    srgbChannelsInRange(pair?.foreground ?? "");
  }, 240_000);
  it("attributes text, border and focus ring tokens separately on one control", async () => {
    const run = await drive(
      [{ route: "/token-button", width: 640, height: 480, reducedMotion: false }],
      ["--fg", "--ring"],
    );
    expect(run.code, run.stderr).toBe(0);
    const block = contrastFactsOf(JSON.parse(readFileSync(run.report, "utf8")));
    const pairs = block.pairs.filter((one) => one.selector === "button#btn");
    const byKind = (kind: ContrastFacts["pairs"][number]["kind"]) =>
      pairs.find((one) => one.kind === kind);
    expect(byKind("text")?.token).toBe("--fg");
    expect(byKind("ui")?.token).toBeUndefined();
    expect(byKind("ring")?.token).toBe("--ring");
  }, 240_000);
});
