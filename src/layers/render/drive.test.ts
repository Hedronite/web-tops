import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
/** Three pages: one settles, one never stops moving, and one answers a different width on each request. */
function serve(): Promise<string> {
  let requests = 0;
  const server = createServer((request, response) => {
    requests += 1;
    const path = request.url ?? "/";
    const body =
      path === "/never"
        ? PAGE(
            '<div class="box"></div><script>setInterval(() => { const box = document.querySelector(".box"); box.style.width = (Math.random() * 500).toFixed(1) + "px"; }, 20);</script>',
          )
        : path === "/flip"
          ? `<!doctype html><html><body><div style="width: ${String(120 + requests * 40)}px; height: 20px"></div></body></html>`
          : PAGE('<div class="box"></div>');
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
    const text = readFileSync(run.report, "utf8");
    const hashes = [...text.matchAll(/"hash": (\d+)/g)].map((match) => match[1]);
    expect(new Set(hashes).size).toBe(2);
    expect(hashes[0]).toBe(hashes[1]);
    expect(hashes[0]).not.toBe(hashes[2]);
  }, 180_000);
});
