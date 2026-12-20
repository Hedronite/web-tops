import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LayerContext } from "../../gate/types.ts";
import { moduleSpecifiers } from "../hygiene/tooling.ts";
import type { EssentialMotion, ExemptSelector } from "../../config/types.ts";
import type { Cell, CellTheme, SettleSettings } from "./types.ts";
/** The packages the driver loads from the project: its own Playwright, as axe and route-bytes do. */
export const toolPackages = (): { readonly playwright: string } => ({
  playwright: "@playwright/test",
});
/** One cell as the driver receives it: the absolute URL, the window, the media state and the theme. */
export interface DriverCell {
  readonly url: string;
  readonly width: number;
  readonly height: number;
  readonly reducedMotion: boolean;
  readonly theme: CellTheme | null;
  /** The route the cell renders, so a contrast finding names the page it came from. */
  readonly route: string;
}
/** What the driver reads: the project, its Playwright, the settle rule, where to write, the matrix and the exemptions. */
export interface DriverRequest {
  readonly cwd: string;
  readonly tools: Readonly<Record<string, string>>;
  readonly settle: SettleSettings;
  readonly report: string;
  /** The motion a project declares essential, each with its reason (W-43). */
  readonly motionAllow: readonly EssentialMotion[];
  readonly exempt: readonly ExemptSelector[];
  /** `layers.themes.tokens`: the colour custom properties a sentinel render traces (W-42); empty runs the render mode. */
  readonly tokens: readonly string[];
  readonly cells: readonly DriverCell[];
}
function driverCell(origin: string, cell: Cell): DriverCell {
  return {
    url: `${origin}${cell.route}`,
    width: cell.width,
    height: cell.height,
    reducedMotion: cell.reducedMotion,
    theme: cell.theme ?? null,
    route: cell.route,
  };
}
/** The motion a project declares essential, or none. */
const motionAllowOf = (context: LayerContext): readonly EssentialMotion[] =>
  renderedOf(context)?.motionAllow ?? [];

/** The selectors a rendered layer exempts from reflow, or none. */
const exemptOf = (context: LayerContext): readonly ExemptSelector[] =>
  renderedOf(context)?.exempt ?? [];

/** The rendered layer as the request sees it: absent or switched off means no allowlist and no exemptions. */
const renderedOf = (context: LayerContext) => context.config.rendered;

/** The colour tokens a sentinel render traces (W-42), or none, which runs the render mode. */
const tokensOf = (context: LayerContext): readonly string[] => context.config.themes?.tokens ?? [];
/** The request the render driver reads (WEB_TOPS.md section 7): one entry per cell of the matrix. */
export function driverRequest(
  context: LayerContext,
  origin: string,
  cells: readonly Cell[],
  settle: SettleSettings,
  report: string,
): DriverRequest {
  return {
    cwd: context.cwd,
    tools: moduleSpecifiers(context.cwd, toolPackages()),
    settle,
    report,
    motionAllow: motionAllowOf(context),
    exempt: exemptOf(context),
    tokens: tokensOf(context),
    cells: cells.map((cell) => driverCell(origin, cell)),
  };
}
/** Writes the request under this layer's output and returns its path. */
export function writeRequest(context: LayerContext, request: DriverRequest): string {
  const directory = join(context.outDir, "rendered");
  mkdirSync(directory, { recursive: true });
  const path = join(directory, "request.json");
  writeFileSync(path, JSON.stringify(request));
  return path;
}
