import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LayerContext } from "../../gate/types.ts";
import type { EssentialMotion } from "../../config/types.ts";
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
}
/** What the driver reads: where the project is, what it may load, the settle rule, where to write, and the matrix. */
export interface DriverRequest {
  readonly cwd: string;
  readonly tools: Readonly<Record<string, string>>;
  readonly settle: SettleSettings;
  readonly report: string;
  /** The motion a project declares essential, each with its reason (W-43). */
  readonly motionAllow: readonly EssentialMotion[];
  readonly cells: readonly DriverCell[];
}
function driverCell(origin: string, cell: Cell): DriverCell {
  return {
    url: `${origin}${cell.route}`,
    width: cell.width,
    height: cell.height,
    reducedMotion: cell.reducedMotion,
    theme: cell.theme ?? null,
  };
}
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
    tools: toolPackages(),
    settle,
    report,
    motionAllow: context.config.rendered?.motionAllow ?? [],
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
