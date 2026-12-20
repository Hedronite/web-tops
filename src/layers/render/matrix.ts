import type { LayerContext } from "../../gate/types.ts";
import type { DistInventory } from "../build/index.ts";
import type { ThemeSchemeEntry } from "../../config/types.ts";
import { resolveScheme } from "../../config/theme-contract.ts";
import type { Cell, CellTheme } from "./types.ts";
/** The desktop and reflow widths section 7 names, when the config declares none. */
export const DEFAULT_WIDTHS: readonly number[] = [1280, 320];
/** One height for every width, so a narrow cell is a narrow window rather than a short one. */
export const CELL_HEIGHT = 900;
/** The routes the config declares: `layers.rendered.routes` first, else the project's `routes`. */
function declaredRoutes(context: LayerContext): readonly string[] | undefined {
  const rendered = context.config.rendered?.routes;
  if (rendered !== undefined && rendered.length > 0) return rendered;
  return context.config.routes;
}
/** The routes the rig renders: the declared ones, or every built page of a site, and none for an app without routes. */
export function routesOf(context: LayerContext, inventory: DistInventory): readonly string[] {
  const declared = declaredRoutes(context);
  if (declared !== undefined && declared.length > 0) return declared;
  return context.config.class === "web-app" ? [] : inventory.pages.map((page) => page.route);
}
function cellTheme(
  themes: NonNullable<LayerContext["config"]["themes"]>,
  entry: ThemeSchemeEntry,
): CellTheme {
  const resolved = resolveScheme(entry);
  return {
    mechanism: themes.mechanism,
    name: themes.name,
    scheme: resolved.value,
    id: resolved.id,
    ...(resolved.colorScheme === undefined ? {} : { colorScheme: resolved.colorScheme }),
  };
}

/**
 * The schemes cells are rendered in: one per declared scheme, after the plain cell. The plain cell is always
 * there, because the keyboard walk and the settle rule read a page with no theme applied (section 7).
 */
export function themesOf(context: LayerContext): readonly (CellTheme | undefined)[] {
  const themes = context.config.themes;
  if (themes === undefined) return [undefined];
  const schemes = themes.schemes.map((entry) => cellTheme(themes, entry));
  // An empty scheme list leaves the plain cell alone, which is the same answer as none declared.
  return [undefined, ...schemes];
}
/** The reduced-motion axis: off alone, or both, when the config asks for the reduced pass. */
export function motionsOf(context: LayerContext): readonly boolean[] {
  return context.config.rendered?.reducedMotion === true ? [false, true] : [false];
}
/** Every cell of route x width x reduced motion x theme, in that order. */
export function cellsOf(
  routes: readonly string[],
  widths: readonly number[],
  motions: readonly boolean[],
  themes: readonly (CellTheme | undefined)[],
): readonly Cell[] {
  return routes.flatMap((route) =>
    widths.flatMap((width) =>
      motions.flatMap((reducedMotion) =>
        themes.map((theme) => ({
          route,
          width,
          height: CELL_HEIGHT,
          reducedMotion,
          ...(theme === undefined ? {} : { theme }),
        })),
      ),
    ),
  );
}
/** The matrix this project's config declares (WEB_TOPS.md sections 7 and 9). */
export function matrixOf(context: LayerContext, inventory: DistInventory): readonly Cell[] {
  const widths = context.config.rendered?.widths ?? DEFAULT_WIDTHS;
  return cellsOf(routesOf(context, inventory), widths, motionsOf(context), themesOf(context));
}
