import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ExemptSelector } from "../../config/types.ts";
import { realExec } from "../../gate/exec.ts";
import { cfg, tempProject } from "../../gate/testkit.ts";
import type { LayerContext } from "../../gate/types.ts";
import { isReport } from "../reflow/report.ts";
import type { OverflowRow, RenderReport } from "../reflow/types.ts";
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
const NARROW = "<!doctype html><html><body>";
/** The page that never stops moving: an element whose width follows a timer. */
const moving = (): string =>
  PAGE(
    '<div class="box"></div><script>setInterval(() => { const box = document.querySelector(".box"); box.style.width = (Math.random() * 500).toFixed(1) + "px"; }, 20);</script>',
  );
/** The pages wider than a 320 px viewport: a plain block, and a table that may scroll sideways by law. */
function widePage(path: string): string | undefined {
  if (path === "/wide") {
    return `${NARROW}<div class="gallery" style="width: 400px; height: 20px"></div></body></html>`;
  }
  if (path === "/table") {
    return `${NARROW}<table style="width: 400px"><tr><td>prices</td></tr></table></body></html>`;
  }
  return undefined;
}
/** Five pages: one settles, one never stops moving, one answers a different width per request, and two are too wide. */
function pageFor(path: string, requests: number): string {
  const fixed = path === "/never" ? moving() : widePage(path);
  if (fixed !== undefined) return fixed;
  return path === "/flip"
    ? `${NARROW}<div style="width: ${String(120 + requests * 40)}px; height: 20px"></div></body></html>`
    : PAGE('<div class="box"></div>');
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
function contextFor(dir: string, exempt: readonly ExemptSelector[] = []): LayerContext {
  return {
    cwd: dir,
    config: cfg({ class: "web-app", rendered: { reducedMotion: false, exempt } }),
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
async function drive(cells: readonly Cell[], exempt: readonly ExemptSelector[] = []): Promise<Run> {
  const origin = await serve();
  const dir = project();
  const context = contextFor(dir, exempt);
  const report = join(context.outDir, "rendered", "report.json");
  const request = writeRequest(context, driverRequest(context, origin, cells, settle, report));
  const result = await realExec(
    process.execPath,
    [join(import.meta.dirname, "drive.mjs"), request],
    { cwd: dir, env: process.env, timeoutMs: 180_000 },
  );
  return { report, code: result.code, stdout: result.stdout, stderr: result.stderr };
}
/** The widest element a cell's first render recorded: the one W-46 would name. */
const firstOverflow = (report: RenderReport, index: number): OverflowRow | undefined =>
  report.cells[index]?.renders[0]?.overflow[0];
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
  it("records what reaches past a 320 px viewport, and the selector that exempts it", async () => {
    const run = await drive(
      [
        { route: "/wide", width: 320, height: 900, reducedMotion: false },
        { route: "/table", width: 320, height: 900, reducedMotion: false },
      ],
      [{ selector: "table", reason: "a data table may scroll sideways" }],
    );
    expect(run.code, run.stderr).toBe(0);
    const parsed: unknown = JSON.parse(readFileSync(run.report, "utf8"));
    expect(isReport(parsed)).toBe(true);
    if (!isReport(parsed)) return;
    const block = firstOverflow(parsed, 0);
    expect(block).toMatchObject({ selector: "div.gallery", exempt: null });
    expect(block?.right ?? 0).toBeGreaterThanOrEqual(400);
    expect(firstOverflow(parsed, 1)).toMatchObject({ selector: "table", exempt: "table" });
  }, 180_000);
  it("applies an attribute theme before the page loads, so its layout differs from the same page without one", async () => {
    const run = await drive([
      { route: "/stable", width: 640, height: 480, reducedMotion: false },
      { route: "/stable", width: 640, height: 480, reducedMotion: false, theme: attribute },
    ]);
    expect(run.code, run.stderr).toBe(0);
    expect(answerOf(readFileSync(run.report, "utf8")).cells.map((row) => row.agreed)).toEqual([
      true,
      true,
    ]);
    const hashes = [...readFileSync(run.report, "utf8").matchAll(/"hash": (\d+)/g)].map(
      (match) => match[1],
    );
    expect(new Set(hashes).size).toBe(2);
    expect(hashes[0]).toBe(hashes[1]);
    expect(hashes[0]).not.toBe(hashes[2]);
  }, 180_000);
});
