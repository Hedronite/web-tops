import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LAYER_KEYS, PROFILES } from "../config/profiles.ts";
import { PROFILES_DIR, loadProfile } from "./profile.ts";

/** profiles/*.yaml (drop-in data, this lane) must agree with src/config/profiles.ts (the one class table). */
describe("drop-in profiles agree with the class table", () => {
  it("has one profile file per launch class and no other", () => {
    const files = readdirSync(PROFILES_DIR)
      .filter((name) => name.endsWith(".yaml"))
      .map((name) => name.replace(/\.yaml$/, ""))
      .sort();
    expect(files).toEqual(PROFILES.map((profile) => profile.class).sort());
  });

  const unmappedReason = (reason: string | undefined): boolean =>
    reason?.startsWith("not mapped for class:") ?? false;

  describe.each(PROFILES)("$class", (table) => {
    const loaded = loadProfile(table.class);
    if (!loaded.ok) throw new Error(loaded.error);
    const { profile } = loaded;

    it("carries the section 5.2 floor, cap and survivors limit", () => {
      expect(profile.coverage_floor).toBe(table.linesFloor);
      expect(profile.crap_cap).toBe(table.crapCap);
      expect(profile.survivors_max).toBe(table.unexplainedSurvivorsMax);
    });

    it("disables a layer as 'not mapped' exactly when the class table does not map it", () => {
      for (const key of LAYER_KEYS) {
        expect(unmappedReason(profile.disabled[key]), key).toBe(!table.layers.includes(key));
      }
    });

    it("says why a layer the class maps is left off, and never that a landed milestone will add it", () => {
      const why =
        /^(not set up by `webtops init`: |not turned on by `webtops init` yet; |ui-components fixture pages are deferred)/;
      for (const key of LAYER_KEYS.filter((layer) => table.layers.includes(layer))) {
        const reason = profile.disabled[key];
        if (reason !== undefined) expect(reason, key).toMatch(why);
      }
      for (const reason of Object.values(profile.disabled)) expect(reason).not.toMatch(/\bM\d\b/);
    });

    it("disables stylelint exactly when the class table does not map that step", () => {
      const unmapped = !table.steps.includes("stylelint");
      expect(profile.disabled["stylelint"]?.startsWith("not mapped for class:") ?? false).toBe(
        unmapped,
      );
    });

    it("leaves astro check to the class table: no astro tools and no astro_check entry in the profile", () => {
      expect(profile.tools).not.toContain("astro");
      expect(profile.tools).not.toContain("@astrojs/check");
      expect(profile.disabled["astro_check"]).toBeUndefined();
    });

    it("turns crap on, leaves mutation off with its reason, and laws off only with a true reason", () => {
      expect(profile.disabled["crap"]).toBeUndefined();
      if (profile.disabled["laws"] !== undefined) {
        expect(profile.disabled["laws"]).toMatch(/^not set up by `webtops init`: \S/);
      }
      expect(profile.disabled["mutation"]).toBe(
        "not set up by `webtops init`: it installs no Stryker",
      );
      expect(profile.tools.filter((tool) => tool.includes("stryker"))).toEqual([]);
      for (const key of ["eslint", "audit", "format", "tests", "coverage"]) {
        expect(profile.disabled[key], key).toBeUndefined();
      }
    });
  });
});
