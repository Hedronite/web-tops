import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PROTOCOL } from "../../config/protocol.ts";
import type { WebTopsConfig } from "../../config/types.ts";
import { toGateConfig } from "../../gate/adapter.ts";
import { cfg, tempProject } from "../../gate/testkit.ts";
import type { Exec, LayerContext } from "../../gate/types.ts";
import { renderCells } from "./run.ts";
import { RENDER_TIMEOUT_MS, settleSettings } from "./settle.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function readReportField(path: string): string {
  const rawReq: unknown = JSON.parse(readFileSync(path, "utf8"));
  const value: unknown =
    typeof rawReq === "object" && rawReq !== null ? Reflect.get(rawReq, "report") : undefined;
  if (typeof value !== "string") throw new Error("bad request");
  return value;
}

function makeContext(timeoutMs?: number): {
  readonly context: LayerContext;
  readonly seen: () => number | undefined;
} {
  const temp = tempProject();
  cleanups.push(temp.cleanup);
  let seenTimeout: number | undefined;
  const exec: Exec = (_command, args, options) => {
    seenTimeout = options?.timeoutMs;
    const reportFile = readReportField(String(args[1]));
    mkdirSync(dirname(reportFile), { recursive: true });
    writeFileSync(reportFile, JSON.stringify({ version: 1, cells: [] }));
    return Promise.resolve({ code: 0, stdout: JSON.stringify({ cells: [] }), stderr: "" });
  };
  const rendered = {
    reducedMotion: false,
    motionAllow: [],
    exempt: [],
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  };
  const context: LayerContext = {
    cwd: temp.dir,
    base: "origin/main",
    enforce: "hard",
    outDir: join(temp.dir, ".web-tops", "out"),
    artifacts: new Map(),
    env: {},
    config: { ...cfg(), rendered },
    exec,
  };
  return { context, seen: () => seenTimeout };
}

const CELL = { route: "/", width: 1280, height: 900, reducedMotion: false } as const;

describe("G1 configurable layers.rendered.timeout_ms", () => {
  it("forwards context.config.rendered.timeoutMs to the driver exec call", async () => {
    const { context, seen } = makeContext(120_000);
    const result = await renderCells(context, "http://127.0.0.1:1234", [CELL], settleSettings());
    expect(result.ok).toBe(true);
    expect(seen()).toBe(120_000);
  });

  it("defaults driver exec timeoutMs to RENDER_TIMEOUT_MS when omitted", async () => {
    const { context, seen } = makeContext();
    const result = await renderCells(context, "http://127.0.0.1:1234", [CELL], settleSettings());
    expect(result.ok).toBe(true);
    expect(seen()).toBe(RENDER_TIMEOUT_MS);
  });

  it("adapts optional rendered routes, widths, and timeout_ms through toGateConfig", () => {
    const raw: WebTopsConfig = {
      protocol: PROTOCOL,
      version: "1",
      package: "demo",
      class: "astro-site",
      enforce: "hard",
      baseline: ".web-tops/baseline.json",
      report: { path: ".web-tops/report.json" },
      layers: { rendered: { routes: ["/"], widths: [1280], timeout_ms: 90_000 } },
    };
    const adapted = toGateConfig(raw, { dependsOnAstro: true });
    expect(adapted.rendered).toMatchObject({
      routes: ["/"],
      widths: [1280],
      timeoutMs: 90_000,
    });
  });
});
