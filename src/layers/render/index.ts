import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Layer, LayerContext, LayerResult } from "../../gate/types.ts";
import { ensureBuild, ensureServer, type DistInventory } from "../build/index.ts";
import { failFinding } from "../hygiene/tooling.ts";
import { cellCount, judgeCells } from "./judge.ts";
import { matrixOf } from "./matrix.ts";
import { missingTool, renderCells } from "./run.ts";
import { settleSettings } from "./settle.ts";
import type { Cell } from "./types.ts";
const stopped = (reason: string, findings: LayerResult["findings"]): LayerResult => ({
  verdict: "fail",
  reason,
  findings,
  artifacts: {},
});
const unjudged = (verdict: "not-run" | "not-evaluated", reason: string): LayerResult => ({
  verdict,
  reason,
  findings: [],
  artifacts: {},
});
/** Nothing to render is never a pass: no built page is `not-evaluated`, no declared route is `not-run`. */
function absent(inventory: DistInventory, cells: readonly Cell[]): LayerResult | undefined {
  if (!existsSync(inventory.distDir)) {
    return stopped("the built directory is missing", [
      failFinding("webtops", "build-missing-dist", "the built directory is missing"),
    ]);
  }
  if (inventory.pages.length === 0)
    return unjudged("not-evaluated", "the build holds no HTML page");
  return cells.length === 0
    ? unjudged("not-run", "web-tops.yaml declares no routes to render")
    : undefined;
}
async function visit(
  context: LayerContext,
  distDir: string,
  cells: readonly Cell[],
): Promise<LayerResult> {
  const server = await ensureServer(context, distDir);
  const rendered = await renderCells(context, server.origin, cells, settleSettings());
  if (!rendered.ok) return stopped(rendered.finding.message, [rendered.finding]);
  const counted = cellCount(cells, rendered.answers);
  if (counted !== undefined) return stopped(counted.message, [counted]);
  return {
    ...judgeCells(cells, rendered.answers),
    artifacts: { "render-report": join(context.outDir, "rendered", "report.json") },
  };
}
function withTools(
  context: LayerContext,
  distDir: string,
  cells: readonly Cell[],
): Promise<LayerResult> {
  const missing = missingTool(context.cwd);
  return missing === undefined
    ? visit(context, distDir, cells)
    : Promise.resolve(
        stopped(`${missing} is not installed in node_modules`, [
          failFinding("webtops", "tool-missing", `${missing} is not installed in node_modules`),
        ]),
      );
}
async function runRendered(context: LayerContext): Promise<LayerResult> {
  const build = await ensureBuild(context);
  if (!build.ok) return stopped(build.reason, build.findings);
  const cells = matrixOf(context, build.inventory);
  const nothing = absent(build.inventory, cells);
  return nothing ?? withTools(context, build.inventory.distDir, cells);
}
/**
 * The render rig of WEB_TOPS.md section 7: every declared route at each width, with or without reduced motion, in every
 * theme, rendered twice and only counted when it settled and both renders agree. It judges no law itself; the readers of
 * M5 read its report.
 */
export const renderLayer = (): Layer => ({
  id: "rendered",
  gate: 6,
  tier: 1,
  classes: ["astro-site", "web-app"],
  requires: ["build"],
  produces: ["render-report"],
  consumes: [{ artifact: "inventory", from: "build" }],
  run: runRendered,
});
