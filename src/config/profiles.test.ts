import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CLASSES, LAYER_KEYS, PROFILES, STEP_KEYS, mapsStep, profileFor } from "./profiles.ts";

const HAS_CLI = existsSync(join(import.meta.dirname, "../../profiles/cli.yaml"));
const HAS_WORKSPACE_ROOT = existsSync(
  join(import.meta.dirname, "../../profiles/workspace-root.yaml"),
);
const LAUNCH = ["ts-library", "ui-components", "astro-site", "web-app", "node-service", "cli"];
const NO_PROFILE = ["config-only", "spa", ""];
const EXPECTED_CLASSES = [
  ...(HAS_CLI ? LAUNCH : LAUNCH.slice(0, -1)),
  ...(HAS_WORKSPACE_ROOT ? ["workspace-root"] : []),
];
const MISSING_PROFILES = [
  ...(HAS_CLI ? [] : ["cli"]),
  ...(HAS_WORKSPACE_ROOT ? [] : ["workspace-root"]),
  ...NO_PROFILE,
];
const FLOORS = [
  ["ts-library", 85, 4, 0],
  ["ui-components", 80, 5, 1],
  ["astro-site", 70, 6, 2],
  ["web-app", 70, 6, 2],
  ["node-service", 80, 5, 1],
  ["cli", 80, 5, 1],
  ["workspace-root", 0, 1, 0],
] as const;
const PRESENT_FLOORS = FLOORS.filter(([name]) => profileFor(name) !== undefined);

describe("R7: the class table", () => {
  it("has a launch profile for the launch classes only", () => {
    expect(PROFILES.map((profile) => profile.class)).toEqual(EXPECTED_CLASSES);
    for (const name of MISSING_PROFILES) {
      expect(profileFor(name), name).toBeUndefined();
    }
    for (const profile of PROFILES) expect(CLASSES).toContain(profile.class);
  });

  it.each(PRESENT_FLOORS)(
    "%s carries the section 5.2 floor %i, CRAP cap %i and survivors %i",
    (name, floor, cap, survivors) => {
      expect(profileFor(name)).toMatchObject({
        linesFloor: floor,
        crapCap: cap,
        unexplainedSurvivorsMax: survivors,
      });
    },
  );

  it("maps the layers section 5.2 gives each class", () => {
    const layersOf = (name: string): readonly string[] | undefined => profileFor(name)?.layers;
    expect(layersOf("ts-library")).toEqual(["package_exports", "size_limit"]);
    expect(layersOf("ui-components")).toEqual([
      "package_exports",
      "size_limit",
      "html_validate",
      "axe",
    ]);
    for (const name of ["astro-site", "web-app"]) {
      expect(layersOf(name), name).toEqual(["html_validate", "axe", "rendered", "themes"]);
    }
    expect(layersOf("node-service")).toEqual([]);
    if (HAS_CLI) expect(layersOf("cli")).toEqual([]);
    if (HAS_WORKSPACE_ROOT) expect(layersOf("workspace-root")).toEqual([]);
  });

  it("maps astro_check to astro-site always, and to web-app and ui-components with astro", () => {
    const among = (key: "steps" | "conditionalSteps", step: string): string[] =>
      PROFILES.filter((profile) => profile[key].some((candidate) => candidate === step)).map(
        (profile) => profile.class,
      );
    expect(among("steps", "astro_check")).toEqual(["astro-site"]);
    expect(among("conditionalSteps", "astro_check")).toEqual(["ui-components", "web-app"]);
  });

  it("maps stylelint to the classes with CSS and the core steps to every class", () => {
    const mapped = (step: string): string[] =>
      PROFILES.filter((profile) => profile.steps.some((candidate) => candidate === step)).map(
        (profile) => profile.class,
      );
    expect(mapped("stylelint")).toEqual(["ui-components", "astro-site", "web-app"]);
    const withCore = PROFILES.filter((profile) => profile.class !== "workspace-root");
    for (const step of ["install", "tsc", "eslint", "format", "dependency_cruiser", "audit"]) {
      expect(mapped(step), step).toHaveLength(withCore.length);
    }
    expect(profileFor("workspace-root")?.steps ?? []).toEqual([]);
  });

  it.each([
    ["astro-site", false, true],
    ["astro-site", true, true],
    ["web-app", false, false],
    ["web-app", true, true],
    ["ui-components", false, false],
    ["ui-components", true, true],
    ["ts-library", true, false],
    ["node-service", true, false],
  ])("mapsStep: %s, depends on astro %s, maps astro_check %s", (name, dependsOnAstro, expected) => {
    const profile = profileFor(name);
    expect(profile).toBeDefined();
    if (profile === undefined) return;
    expect(mapsStep(profile, "astro_check", { dependsOnAstro })).toBe(expected);
    expect(mapsStep(profile, "eslint", { dependsOnAstro })).toBe(true);
  });

  it("maps the cli core steps and no astro check once it has a profile", () => {
    const profile = profileFor("cli");
    if (profile === undefined) return;
    expect(mapsStep(profile, "eslint", { dependsOnAstro: false })).toBe(true);
    expect(mapsStep(profile, "astro_check", { dependsOnAstro: true })).toBe(false);
  });

  it("only maps known layers and steps", () => {
    for (const profile of PROFILES) {
      for (const layer of profile.layers) expect(LAYER_KEYS).toContain(layer);
      for (const step of [...profile.steps, ...profile.conditionalSteps]) {
        expect(STEP_KEYS).toContain(step);
      }
    }
  });
});
