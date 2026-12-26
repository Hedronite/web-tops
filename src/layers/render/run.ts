import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { resolvePackage } from "../../lock/resolve.ts";
import type { LayerContext } from "../../gate/types.ts";
import type { RawFinding } from "../../report/findings.ts";
import { failFinding, isRecord, launchFailure, parseJson } from "../hygiene/tooling.ts";
import { RENDER_TIMEOUT_MS } from "./settle.ts";
import { driverRequest, toolPackages, writeRequest } from "./request.ts";
import type { Cell, CellAnswer, SettleSettings } from "./types.ts";
/** The driver answered and the report it writes exists, or the finding that says why it did not. */
export type Rendered =
  | { readonly ok: true; readonly answers: readonly CellAnswer[] }
  | { readonly ok: false; readonly finding: RawFinding };

/** The first tool package the project has not installed, else undefined. */
export const missingTool = (cwd: string): string | undefined =>
  Object.values(toolPackages()).find((name) => resolvePackage(cwd, name) === undefined);

function isCellAnswer(value: unknown): value is CellAnswer {
  return (
    isRecord(value) && typeof value["status"] === "number" && typeof value["agreed"] === "boolean"
  );
}

/** The driver's stdout: one answer per cell, in the order the request named them. */
export function answersOf(stdout: string): readonly CellAnswer[] | undefined {
  const parsed = parseJson(stdout);
  if (!isRecord(parsed)) return undefined;
  const cells: unknown = parsed["cells"];
  if (!Array.isArray(cells)) return undefined;
  const answers: unknown[] = cells;
  return answers.every(isCellAnswer) ? answers : undefined;
}

/** The first lines of what the driver wrote: Playwright says what is wrong first and prints its advice after. */
const first = (text: string): string => text.trim().split("\n").slice(0, 4).join("\n");

function refused(rule: string, message: string): Rendered {
  return { ok: false, finding: failFinding("webtops", rule, message) };
}

/** Where this layer's report goes: `.web-tops/out/<build-output>/rendered/report.json`. */
export function reportPath(context: LayerContext): string {
  const directory = join(context.outDir, "rendered");
  mkdirSync(directory, { recursive: true });
  return join(directory, "report.json");
}

/** What a driver that exited 0 leaves behind: one answer per cell and the report it wrote. */
function readRun(stdout: string, report: string): Rendered {
  const answers = answersOf(stdout);
  if (answers === undefined) {
    return refused("render-unreadable", "the render driver's answer is not a cell per request");
  }
  return existsSync(report)
    ? { ok: true, answers }
    : refused("render-no-report", `the render driver wrote no report at ${report}`);
}
const renderTimeout = (context: LayerContext): number =>
  context.config.rendered?.timeoutMs ?? RENDER_TIMEOUT_MS;

/** Runs the driver under `node` on the served pages; the time limit also reaps the browser it started. */
export async function renderCells(
  context: LayerContext,
  origin: string,
  cells: readonly Cell[],
  settle: SettleSettings,
): Promise<Rendered> {
  const report = reportPath(context);
  const request = writeRequest(context, driverRequest(context, origin, cells, settle, report));
  const result = await context.exec("node", [join(import.meta.dirname, "drive.mjs"), request], {
    cwd: context.cwd,
    env: context.env,
    timeoutMs: renderTimeout(context),
  });
  const launch = launchFailure("webtops", "rendered", result);
  if (launch !== undefined) return { ok: false, finding: launch };
  return result.code === 0
    ? readRun(result.stdout, report)
    : refused(
        "render-failed",
        `the render driver exited ${String(result.code)}: ${first(result.stderr)}`,
      );
}
