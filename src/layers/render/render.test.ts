import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cfg, tempProject } from "../../gate/testkit.ts";
import type { Exec, ExecOptions, ExecResult, LayerContext } from "../../gate/types.ts";
import { renderLayer } from "./index.ts";
import { RENDER_TIMEOUT_MS } from "./settle.ts";
import type { DriverRequest } from "./request.ts";
const closers: (() => Promise<void>)[] = [];
const made: (() => void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  for (const cleanup of made.splice(0)) cleanup();
});
interface Site {
  readonly dir: string;
  readonly inventory: string;
  readonly pages: readonly string[];
}
/** A temp project with a built site (`dist/`) and the build layer's inventory artifact for it. */
function site(routes: readonly string[]): Site {
  const temp = tempProject();
  made.push(temp.cleanup);
  const dist = join(temp.dir, "dist");
  mkdirSync(dist, { recursive: true });
  const files: string[] = [];
  const pages = routes.map((route) => {
    const file = route === "/" ? "index.html" : `${route.replace(/^\/|\/$/gu, "")}/index.html`;
    mkdirSync(dirname(join(dist, file)), { recursive: true });
    writeFileSync(join(dist, file), "<!doctype html><title>page</title>\n");
    files.push(file);
    return { route, file, bytes: 40 };
  });
  const inventory = join(temp.dir, ".web-tops", "out", "build", "inventory.json");
  mkdirSync(dirname(inventory), { recursive: true });
  writeFileSync(inventory, JSON.stringify({ version: 1, distDir: dist, pages, files }));
  return { dir: temp.dir, inventory, pages: routes };
}
function installPlaywright(dir: string): void {
  mkdirSync(join(dir, "node_modules", "@playwright", "test"), { recursive: true });
  writeFileSync(join(dir, "node_modules", "@playwright", "test", "package.json"), "{}\n");
}
interface Reply {
  readonly code: number;
  readonly stdout: string;
  readonly stderr?: string;
  /** Whether the driver leaves its report behind, as a driver that ran does. */
  readonly writeReport: boolean;
  readonly failure?: "tool-missing" | "tool-timeout";
}
function isRequest(value: unknown): value is DriverRequest {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "cwd") === "string" &&
    Array.isArray(Reflect.get(value, "cells"))
  );
}
/** The request the layer wrote, or the reason it is not one. */
function parseRequest(path: string): DriverRequest {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isRequest(parsed)) throw new Error("the render request is not a request");
  return parsed;
}
interface Call {
  readonly command: string;
  readonly args: readonly string[];
  readonly timeoutMs: number | undefined;
}
/** A stand-in driver: it reads the request, answers as told, and leaves the report when told to. */
function driver(answer: Reply): {
  readonly exec: Exec;
  readonly requests: DriverRequest[];
  readonly calls: Call[];
} {
  const requests: DriverRequest[] = [];
  const calls: Call[] = [];
  const callOf = (command: string, args: readonly string[], options?: ExecOptions): Call => ({
    command,
    args,
    timeoutMs: options?.timeoutMs,
  });
  const exec: Exec = (command, args, options) => {
    calls.push(callOf(command, args, options));
    const request = parseRequest(String(args[1]));
    requests.push(request);
    if (answer.writeReport) writeFileSync(request.report, '{"version":1,"cells":[]}\n');
    const result: ExecResult = {
      code: answer.code,
      stdout: answer.stdout,
      stderr: answer.stderr ?? "",
      ...(answer.failure === undefined ? {} : { failure: answer.failure }),
    };
    return Promise.resolve(result);
  };
  return { exec, requests, calls };
}
function contextFor(target: Site, exec: Exec): LayerContext {
  return {
    cwd: target.dir,
    config: cfg({
      class: "web-app",
      routes: target.pages,
      rendered: { reducedMotion: false, motionAllow: [], widths: [1280, 320], exempt: [] },
    }),
    base: "origin/main",
    enforce: "hard",
    env: {},
    exec,
    outDir: join(target.dir, ".web-tops", "out", "build-output"),
    artifacts: new Map([["inventory", target.inventory]]),
    runCache: new Map(),
    onCleanup: (close) => {
      closers.push(close);
    },
  };
}
const agreedFor = (count: number): string =>
  JSON.stringify({ cells: Array.from({ length: count }, () => ({ status: 200, agreed: true })) });
describe("G1 the rendered layer", () => {
  it("declares gate 6's rendered sub-layer: built pages, one report, the build's inventory in", () => {
    const layer = renderLayer();
    expect(layer.id).toBe("rendered");
    expect(layer.gate).toBe(6);
    expect(layer.tier).toBe(1);
    expect(layer.classes).toEqual(["astro-site", "web-app"]);
    expect(layer.requires).toEqual(["build"]);
    expect(layer.produces).toEqual(["render-report"]);
    expect(layer.consumes).toEqual([{ artifact: "inventory", from: "build" }]);
  });
  it("renders every route at every width and passes when each cell agreed", async () => {
    const target = site(["/", "/docs/"]);
    installPlaywright(target.dir);
    const { exec, requests, calls } = driver({ code: 0, stdout: agreedFor(4), writeReport: true });
    const result = await renderLayer().run(contextFor(target, exec));
    expect(result.verdict).toBe("pass");
    expect(result.findings).toEqual([]);
    expect(result.artifacts).toEqual({
      "render-report": join(
        target.dir,
        ".web-tops",
        "out",
        "build-output",
        "rendered",
        "report.json",
      ),
    });
    expect(calls).toEqual([
      {
        command: "node",
        args: [
          join(import.meta.dirname, "drive.mjs"),
          expect.stringContaining("rendered/request.json"),
        ],
        timeoutMs: RENDER_TIMEOUT_MS,
      },
    ]);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.settle).toEqual({
      quietMs: 500,
      stableSamples: 2,
      sampleMs: 100,
      timeoutMs: 15_000,
    });
    expect(
      requests[0]?.cells.map((cell) => `${new URL(cell.url).pathname}@${String(cell.width)}`),
    ).toEqual(["/@1280", "/@320", "/docs/@1280", "/docs/@320"]);
    expect(requests[0]?.cells.every((cell) => cell.theme === null && !cell.reducedMotion)).toBe(
      true,
    );
  });
  it("does not evaluate a cell whose two renders disagree, and names it", async () => {
    const target = site(["/"]);
    installPlaywright(target.dir);
    const stdout = JSON.stringify({
      cells: [
        { status: 200, agreed: true },
        { status: 200, agreed: false, reason: "layout 1 vs 2" },
      ],
    });
    const result = await renderLayer().run(
      contextFor(target, driver({ code: 0, stdout, writeReport: true }).exec),
    );
    expect(result.verdict).toBe("not-evaluated");
    expect(result.findings).toEqual([
      {
        tool: "webtops",
        rule: "render-disagreed",
        verdict: "not-evaluated",
        message: "/ at 320x900: layout 1 vs 2",
      },
    ]);
  });
  it("fails a route the server did not serve", async () => {
    const target = site(["/"]);
    installPlaywright(target.dir);
    const stdout = JSON.stringify({
      cells: [
        { status: 404, agreed: true },
        { status: 200, agreed: true },
      ],
    });
    const result = await renderLayer().run(
      contextFor(target, driver({ code: 0, stdout, writeReport: true }).exec),
    );
    expect(result.verdict).toBe("fail");
    expect(result.findings[0]?.rule).toBe("render-route-not-served");
  });
  it("fails a driver that exited non-zero, and one that answered an unreadable shape", async () => {
    const target = site(["/"]);
    installPlaywright(target.dir);
    const crashed = await renderLayer().run(
      contextFor(
        target,
        driver({
          code: 2,
          stdout: "",
          stderr: "\n  browser failed  \nline two\nline three\nline four\nline five\n",
          writeReport: false,
        }).exec,
      ),
    );
    expect(crashed.verdict).toBe("fail");
    expect(crashed.findings[0]).toEqual({
      tool: "webtops",
      rule: "render-failed",
      verdict: "fail",
      message: `the render driver exited 2: ${["browser failed  ", "line two", "line three", "line four"].join("\n")}`,
    });
    const garbled = await renderLayer().run(
      contextFor(target, driver({ code: 0, stdout: "{", writeReport: true }).exec),
    );
    expect(garbled.findings[0]?.rule).toBe("render-unreadable");
  });
  it("fails a driver that left no report, and one that could not start", async () => {
    const target = site(["/"]);
    installPlaywright(target.dir);
    const missingReport = await renderLayer().run(
      contextFor(target, driver({ code: 0, stdout: agreedFor(2), writeReport: false }).exec),
    );
    expect(missingReport.findings[0]).toEqual({
      tool: "webtops",
      rule: "render-no-report",
      verdict: "fail",
      message: `the render driver wrote no report at ${join(
        target.dir,
        ".web-tops",
        "out",
        "build-output",
        "rendered",
        "report.json",
      )}`,
    });
    const unstartable = await renderLayer().run(
      contextFor(
        target,
        driver({ code: 1, stdout: "", writeReport: false, failure: "tool-missing" }).exec,
      ),
    );
    expect(unstartable.verdict).toBe("fail");
    expect(unstartable.findings[0]).toEqual({
      tool: "webtops",
      rule: "tool-missing",
      verdict: "fail",
      message: "rendered is not installed or not on PATH",
    });
  });
  it("fails an answer that is not a cell per request: a missing list, and a cell with no verdict", async () => {
    const target = site(["/"]);
    installPlaywright(target.dir);
    const noList = await renderLayer().run(
      contextFor(target, driver({ code: 0, stdout: '{"cells":"nope"}', writeReport: true }).exec),
    );
    expect(noList.findings[0]?.rule).toBe("render-unreadable");
    const noVerdict = await renderLayer().run(
      contextFor(
        target,
        driver({ code: 0, stdout: '{"cells":[{"status":200}]}', writeReport: true }).exec,
      ),
    );
    expect(noVerdict.findings[0]?.rule).toBe("render-unreadable");
    const textStatus = await renderLayer().run(
      contextFor(
        target,
        driver({ code: 0, stdout: '{"cells":[{"status":"200","agreed":true}]}', writeReport: true })
          .exec,
      ),
    );
    expect(textStatus.findings[0]).toEqual({
      tool: "webtops",
      rule: "render-unreadable",
      verdict: "fail",
      message: "the render driver's answer is not a cell per request",
    });
  });
  it("fails an answer whose cell count is not the matrix's", async () => {
    const target = site(["/"]);
    installPlaywright(target.dir);
    const result = await renderLayer().run(
      contextFor(target, driver({ code: 0, stdout: agreedFor(1), writeReport: true }).exec),
    );
    expect(result.verdict).toBe("fail");
    expect(result.findings[0]?.rule).toBe("render-cell-count");
    expect(result.findings[0]?.message).toBe("the render driver answered 1 cells of 2");
  });
  it("fails on a build that did not run, without starting the driver", async () => {
    const target = site(["/"]);
    installPlaywright(target.dir);
    const commands: string[] = [];
    const exec: Exec = (command) => {
      commands.push(command);
      return Promise.resolve({ code: 1, stdout: "", stderr: "boom" });
    };
    const context = contextFor(target, exec);
    const result = await renderLayer().run({
      ...context,
      config: cfg({
        class: "web-app",
        routes: target.pages,
        build: { command: "exit 1", dir: "dist" },
      }),
      artifacts: new Map(),
    });
    expect(result.verdict).toBe("fail");
    expect(result.reason).toContain('build command "exit 1" failed');
    expect(commands).toEqual(["sh"]);
  });
  it("fails when the built directory itself is missing", async () => {
    const target = site(["/"]);
    installPlaywright(target.dir);
    rmSync(join(target.dir, "dist"), { recursive: true, force: true });
    const result = await renderLayer().run(
      contextFor(target, driver({ code: 0, stdout: agreedFor(0), writeReport: true }).exec),
    );
    expect(result).toMatchObject({
      verdict: "fail",
      reason: "the built directory is missing",
    });
    expect(result.findings[0]).toEqual({
      tool: "webtops",
      rule: "build-missing-dist",
      verdict: "fail",
      message: "the built directory is missing",
    });
  });
  it("fails when the project's Playwright is missing, without starting a driver", async () => {
    const target = site(["/"]);
    const exec: Exec = () => Promise.reject(new Error("the driver must not run"));
    const result = await renderLayer().run(contextFor(target, exec));
    expect(result.verdict).toBe("fail");
    expect(result.reason).toBe("@playwright/test is not installed in node_modules");
    expect(result.findings[0]).toEqual({
      tool: "webtops",
      rule: "tool-missing",
      verdict: "fail",
      message: "@playwright/test is not installed in node_modules",
    });
  });
  it("treats a Playwright directory with no package.json as not installed", async () => {
    const target = site(["/"]);
    mkdirSync(join(target.dir, "node_modules", "@playwright", "test"), { recursive: true });
    const result = await renderLayer().run(
      contextFor(target, () => Promise.reject(new Error("the driver must not run"))),
    );
    expect(result).toMatchObject({
      verdict: "fail",
      reason: "@playwright/test is not installed in node_modules",
    });
  });
  it("is not-evaluated with no built page, and not-run for an app that declares no route", async () => {
    const empty = site([]);
    installPlaywright(empty.dir);
    const noPages = await renderLayer().run(
      contextFor(empty, driver({ code: 0, stdout: agreedFor(0), writeReport: true }).exec),
    );
    expect(noPages).toMatchObject({
      verdict: "not-evaluated",
      reason: "the build holds no HTML page",
    });
    const target = site(["/"]);
    installPlaywright(target.dir);
    const context = contextFor(
      target,
      driver({ code: 0, stdout: agreedFor(0), writeReport: true }).exec,
    );
    const noRoutes = await renderLayer().run({
      ...context,
      config: cfg({ class: "web-app", routes: [] }),
    });
    expect(noRoutes).toMatchObject({
      verdict: "not-run",
      reason: "web-tops.yaml declares no routes to render",
    });
  });
});
