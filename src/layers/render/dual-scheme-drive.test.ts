import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { judgeContrast } from "../contrast/judge.ts";
import { isReport as isContrastReport } from "../contrast/report.ts";
import type { ContrastFacts, ContrastReport } from "../contrast/types.ts";
import { realExec } from "../../gate/exec.ts";
import { cfg, tempProject } from "../../gate/testkit.ts";
import type { LayerContext } from "../../gate/types.ts";
import { isRecord } from "../hygiene/tooling.ts";
import { driverRequest, writeRequest } from "./request.ts";
import type { Cell, CellTheme, SettleSettings } from "./types.ts";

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

const STYLE = (darkColour: string): string => `<style>
body { margin: 0; background: #fff; }
.note { font-size: 16px; }
:root[data-preset="neutral"] .note { color: #111; }
@media (prefers-color-scheme: dark) {
  :root[data-preset="neutral"] .note { color: ${darkColour}; }
}
</style><p class="note">prices</p>`;

const PAGES: Readonly<Record<string, string>> = {
  "/broken": `<!doctype html><html><head>${STYLE("#ddd")}</head><body></body></html>`,
  "/fixed": `<!doctype html><html><head>${STYLE("#111")}</head><body></body></html>`,
};

const THEMES: readonly CellTheme[] = [
  {
    mechanism: "attribute",
    name: "data-preset",
    scheme: "neutral",
    id: "neutral-light",
    colorScheme: "light",
  },
  {
    mechanism: "attribute",
    name: "data-preset",
    scheme: "neutral",
    id: "neutral-dark",
    colorScheme: "dark",
  },
];

function cellsFor(route: string): readonly Cell[] {
  return THEMES.map((theme) => ({
    route,
    width: 640,
    height: 480,
    reducedMotion: false,
    theme,
  }));
}

function serve(): Promise<string> {
  const server = createServer((request, response) => {
    const html = PAGES[request.url ?? "/"];
    response.writeHead(html === undefined ? 404 : 200, {
      "content-type": "text/html; charset=utf-8",
    });
    response.end(html ?? "not found");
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

function contextFor(dir: string): LayerContext {
  return {
    cwd: dir,
    config: cfg({
      class: "web-app",
      themes: {
        mechanism: "attribute",
        name: "data-preset",
        schemes: [
          { value: "neutral", color_scheme: "light" },
          { value: "neutral", color_scheme: "dark" },
        ],
      },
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

async function drive(cells: readonly Cell[]): Promise<Run> {
  const origin = await serve();
  const dir = project();
  const context = contextFor(dir);
  const report = join(context.outDir, "rendered", "report.json");
  const request = writeRequest(context, driverRequest(context, origin, cells, settle, report));
  const result = await realExec(
    process.execPath,
    [join(import.meta.dirname, "drive.mjs"), request],
    { cwd: dir, env: process.env, timeoutMs: 180_000 },
  );
  return { report, code: result.code, stderr: result.stderr };
}

function parsedReport(path: string): ContrastReport {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isContrastReport(parsed)) throw new Error("the report is not a contrast report");
  return parsed;
}

function cellThemes(report: ContrastReport): unknown[] {
  return report.cells.map((cell) => (isRecord(cell) ? Reflect.get(cell, "theme") : undefined));
}

function pairs(report: ContrastReport): readonly ContrastFacts["pairs"][number][] {
  return report.cells.flatMap((cell) => cell.contrast?.pairs ?? []);
}

describe.skipIf(insideStryker || scopeCoverage)(
  "G4 dual-scheme W-42 contrast trace in Chromium",
  () => {
    it("passes neutral in light mode, catches the dark media-rule failure, and passes once fixed", async () => {
      const broken = await drive(cellsFor("/broken"));
      expect(broken.code, broken.stderr).toBe(0);
      const brokenReport = parsedReport(broken.report);
      expect(cellThemes(brokenReport)).toEqual(["neutral-light", "neutral-dark"]);
      const brokenPairs = pairs(brokenReport);
      expect(
        brokenPairs.some((pair) => pair.theme === "neutral-light" && pair.selector === "p.note"),
      ).toBe(true);
      expect(
        brokenPairs.some((pair) => pair.theme === "neutral-dark" && pair.selector === "p.note"),
      ).toBe(true);
      const refused = judgeContrast(brokenReport);
      expect(refused.verdict).toBe("refuse");
      const messages =
        refused.verdict === "refuse" ? refused.findings.map((one) => one.message) : [];
      expect(
        messages.some((message) => message.includes("neutral-dark") && message.includes("p.note")),
      ).toBe(true);
      expect(messages.some((message) => message.includes("neutral-light at"))).toBe(false);

      const fixed = await drive(cellsFor("/fixed"));
      expect(fixed.code, fixed.stderr).toBe(0);
      const fixedReport = parsedReport(fixed.report);
      expect(cellThemes(fixedReport)).toEqual(["neutral-light", "neutral-dark"]);
      expect(judgeContrast(fixedReport).verdict).toBe("pass");
    }, 240_000);
  },
);
