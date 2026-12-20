import { describe, expect, it } from "vitest";
import { cfg } from "../../gate/testkit.ts";
import type { LayerContext } from "../../gate/types.ts";
import { describeCell, judgeCells } from "./judge.ts";
import { themesOf } from "./matrix.ts";
import { colorScheme, colorSchemeOf } from "./motion.ts";
import { driverRequest } from "./request.ts";
import type { Cell, SettleSettings } from "./types.ts";

function context(): LayerContext {
  return {
    cwd: "/p",
    config: cfg({
      class: "astro-site",
      routes: ["/"],
      themes: {
        mechanism: "attribute",
        name: "data-preset",
        schemes: [
          "legacy",
          { value: "neutral", color_scheme: "light" },
          { value: "neutral", color_scheme: "dark", id: "night" },
        ],
      },
    }),
    base: "origin/main",
    enforce: "hard",
    env: {},
    exec: () => Promise.reject(new Error("no exec")),
    outDir: "/out",
    artifacts: new Map(),
  };
}

const settle: SettleSettings = { quietMs: 1, stableSamples: 1, sampleMs: 1, timeoutMs: 1 };
const darkCell: Cell = {
  route: "/",
  width: 640,
  height: 480,
  reducedMotion: false,
  theme: {
    mechanism: "attribute",
    name: "data-preset",
    scheme: "neutral",
    id: "neutral-dark",
    colorScheme: "dark",
  },
};

describe("dual-scheme theme resolution in render cells", () => {
  it("resolves plain strings and object schemes with distinct ids and color schemes", () => {
    expect(themesOf(context())).toStrictEqual([
      undefined,
      { mechanism: "attribute", name: "data-preset", scheme: "legacy", id: "legacy" },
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
        id: "night",
        colorScheme: "dark",
      },
    ]);
  });

  it("forwards the resolved scheme id and color scheme into the driver request", () => {
    const cells = themesOf(context()).flatMap((theme) =>
      theme === undefined ? [] : [{ ...darkCell, theme }],
    );
    const request = driverRequest(context(), "http://127.0.0.1", cells, settle, "report.json");
    expect(request.cells.map((cell) => cell.theme)).toStrictEqual(
      themesOf(context()).flatMap((theme) => (theme === undefined ? [] : [theme])),
    );
  });

  it("records the resolved scheme id in rendered findings and cell descriptions", () => {
    expect(describeCell(darkCell)).toContain("scheme neutral-dark");
    expect(describeCell(darkCell)).not.toContain("scheme neutral,");
    const judged = judgeCells([darkCell], [{ status: 500, agreed: true }]);
    expect(judged.verdict).toBe("fail");
    expect(judged.findings[0]?.message).toContain("scheme neutral-dark");
    const plain: Cell = {
      route: "/",
      width: 320,
      height: 480,
      reducedMotion: false,
      theme: { mechanism: "class", name: "theme", scheme: "dark" },
    };
    expect(describeCell(plain)).toContain("scheme dark");
  });

  it("chooses context color scheme from explicit colorScheme or plain media mechanism", () => {
    expect(colorSchemeOf(null)).toBeUndefined();
    expect(colorSchemeOf({ mechanism: "media", scheme: "dark" })).toBe("dark");
    expect(colorSchemeOf({ mechanism: "class", scheme: "dark" })).toBeUndefined();
    expect(colorSchemeOf({ mechanism: "class", scheme: "neutral", colorScheme: "dark" })).toBe(
      "dark",
    );
    expect(colorScheme(null)).toEqual({});
    expect(colorScheme({ mechanism: "media", scheme: "light" })).toEqual({ colorScheme: "light" });
    expect(colorScheme({ mechanism: "attribute", scheme: "neutral", colorScheme: "dark" })).toEqual(
      { colorScheme: "dark" },
    );
    expect(colorScheme({ mechanism: "attribute", scheme: "neutral" })).toEqual({});
  });
});
