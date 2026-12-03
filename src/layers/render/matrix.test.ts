import { describe, expect, it } from "vitest";
import { cfg } from "../../gate/testkit.ts";
import type { LayerContext } from "../../gate/types.ts";
import type { DistInventory } from "../build/index.ts";
import {
  CELL_HEIGHT,
  DEFAULT_WIDTHS,
  cellsOf,
  matrixOf,
  motionsOf,
  routesOf,
  themesOf,
} from "./matrix.ts";
const inventory: DistInventory = {
  distDir: "/dist",
  pages: [
    { route: "/", file: "index.html", bytes: 100 },
    { route: "/docs/", file: "docs/index.html", bytes: 100 },
  ],
  files: ["index.html", "docs/index.html"],
};
function contextFor(over: Partial<LayerContext["config"]> = {}): LayerContext {
  return {
    cwd: "/project",
    config: cfg({ class: "astro-site", ...over }),
    base: "origin/main",
    enforce: "hard",
    env: {},
    exec: () => Promise.reject(new Error("no exec in a matrix test")),
    outDir: "/out",
    artifacts: new Map(),
  };
}
describe("G1 the render matrix", () => {
  it("renders a declared route at the desktop width and 320 px, without a reduced pass, in no theme", () => {
    const cells = matrixOf(contextFor({ routes: ["/", "/docs/"] }), inventory);
    expect(cells).toHaveLength(4);
    expect(cells.map((cell) => `${cell.route}@${String(cell.width)}`)).toEqual([
      "/@1280",
      "/@320",
      "/docs/@1280",
      "/docs/@320",
    ]);
    expect(cells.every((cell) => cell.height === CELL_HEIGHT)).toBe(true);
    expect(cells.every((cell) => !cell.reducedMotion && cell.theme === undefined)).toBe(true);
    expect(DEFAULT_WIDTHS).toEqual([1280, 320]);
  });
  it("renders each width again with reduce emulated when layers.rendered.reduced_motion is on", () => {
    const cells = matrixOf(
      contextFor({
        routes: ["/"],
        rendered: { reducedMotion: true, motionAllow: [], widths: [320], exempt: [] },
      }),
      inventory,
    );
    expect(cells.map((cell) => cell.reducedMotion)).toEqual([false, true]);
    expect(cells.every((cell) => cell.width === 320)).toBe(true);
  });
  it("prefers layers.rendered.routes over the project's routes", () => {
    const context = contextFor({
      routes: ["/", "/about/"],
      rendered: { reducedMotion: false, motionAllow: [], routes: ["/only/"], exempt: [] },
    });
    expect(routesOf(context, inventory)).toEqual(["/only/"]);
  });
  it("renders every built page of a site with no declared routes, and no cell for an app with none", () => {
    expect(routesOf(contextFor({ class: "astro-site" }), inventory)).toEqual(["/", "/docs/"]);
    expect(routesOf(contextFor({ class: "web-app" }), inventory)).toEqual([]);
  });
  it("adds one cell per declared scheme when the theme contract declares a switch and its schemes", () => {
    const context = contextFor({
      routes: ["/"],
      rendered: { reducedMotion: false, motionAllow: [], widths: [320], exempt: [] },
      themes: { mechanism: "attribute", name: "data-theme", schemes: ["light", "dark"] },
    });
    const cells = matrixOf(context, inventory);
    // The plain cell comes first: the keyboard walk and the settle rule read a page with no theme applied.
    expect(cells.map((cell) => cell.theme?.scheme)).toEqual([undefined, "light", "dark"]);
    expect(
      cells
        .filter((cell) => cell.theme !== undefined)
        .every((cell) => cell.theme?.mechanism === "attribute"),
    ).toBe(true);
    expect(themesOf(context)).toHaveLength(3);
  });
  it("renders the plain cell alone when the theme contract declares no scheme", () => {
    const context = contextFor({
      routes: ["/"],
      rendered: { reducedMotion: false, motionAllow: [], widths: [320], exempt: [] },
      themes: { mechanism: "attribute", name: "data-theme", schemes: [] },
    });
    expect(themesOf(context)).toEqual([undefined]);
  });
  it("keeps the project's routes when the rendered layer declares an empty list of its own", () => {
    const own = contextFor({
      class: "web-app",
      routes: ["/about/"],
      rendered: { reducedMotion: false, motionAllow: [], routes: [], exempt: [] },
    });
    expect(routesOf(own, inventory)).toEqual(["/about/"]);
    const none = contextFor({ class: "astro-site", routes: [] });
    expect(routesOf(none, inventory)).toEqual(["/", "/docs/"]);
  });
  it("falls through an empty declared list to the built pages, and treats no scheme as no theme", () => {
    const empty = contextFor({
      class: "astro-site",
      rendered: { reducedMotion: false, motionAllow: [], routes: [], exempt: [] },
    });
    expect(routesOf(empty, inventory)).toEqual(["/", "/docs/"]);
    const schemes = contextFor({
      routes: ["/"],
      themes: { mechanism: "class", name: "theme", schemes: [] },
    });
    expect(themesOf(schemes)).toEqual([undefined]);
    expect(matrixOf(schemes, inventory)).toHaveLength(2);
  });
  it("carries no theme when none is declared, and no reduced pass unless asked", () => {
    const context = contextFor({ routes: ["/"] });
    expect(themesOf(context)).toEqual([undefined]);
    expect(motionsOf(context)).toEqual([false]);
    expect(
      motionsOf(
        contextFor({
          routes: ["/"],
          rendered: { reducedMotion: true, motionAllow: [], exempt: [] },
        }),
      ),
    ).toEqual([false, true]);
  });
  it("is the product of route, width, motion and theme, in that order", () => {
    const cells = cellsOf(
      ["/a", "/b"],
      [1000, 320],
      [false, true],
      [
        { mechanism: "class", name: "theme", scheme: "light" },
        { mechanism: "class", name: "theme", scheme: "dark" },
      ],
    );
    expect(cells).toHaveLength(2 * 2 * 2 * 2);
    expect(cells[0]).toEqual({
      route: "/a",
      width: 1000,
      height: CELL_HEIGHT,
      reducedMotion: false,
      theme: { mechanism: "class", name: "theme", scheme: "light" },
    });
    expect(cells.at(-1)?.theme?.scheme).toBe("dark");
    expect(cells.at(-1)?.reducedMotion).toBe(true);
  });
});
