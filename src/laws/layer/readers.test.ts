import { describe, expect, it } from "vitest";
import { artifactOf, defaultReaders, optionalInputs } from "./readers.ts";

describe("G4 the artifact each tool's reader reads", () => {
  it("is the JSON of attw, dependency-cruiser and publint, by the tool", () => {
    expect(artifactOf({ tool: "attw", name: "profile" })).toBe("attw-json");
    expect(artifactOf({ tool: "dependency-cruiser", name: "no-circular" })).toBe(
      "dependency-cruiser-json",
    );
    expect(artifactOf({ tool: "publint", name: "pack" })).toBe("publint-json");
    expect(artifactOf({ tool: "astro-check", name: "astro check" })).toBe("astro-check-json");
    expect(artifactOf({ tool: "stylelint", name: "block-no-empty" })).toBe("stylelint-json");
    expect(artifactOf({ tool: "axe", name: "axe" })).toBe("axe-report");
    expect(artifactOf({ tool: "bytes", name: "page-js-bytes" })).toBe("bytes-json");
    expect(artifactOf({ tool: "html-validate", name: "html-validate" })).toBe("html-report");
    expect(artifactOf({ tool: "route-bytes", name: "route-js-bytes" })).toBe("route-bytes-json");
    expect(artifactOf({ tool: "focus", name: "visible-focus" })).toBe("render-report");
    expect(artifactOf({ tool: "reflow", name: "no-horizontal-scroll" })).toBe("render-report");
  });

  it("follows the rule for bun, which runs two checks", () => {
    expect(artifactOf({ tool: "bun", name: "audit" })).toBe("audit-json");
    expect(artifactOf({ tool: "bun", name: "install --frozen-lockfile" })).toBe("install-json");
    expect(artifactOf({ tool: "bun", name: "pack" })).toBeUndefined();
  });

  it("is none for a rule read from gate 1's ESLint or compiler output, and for a rule of bun's by another tool's name", () => {
    expect(artifactOf({ tool: "eslint", name: "no-explicit-any" })).toBeUndefined();
    expect(artifactOf({ tool: "tsc", name: "strict" })).toBeUndefined();
    expect(artifactOf({ tool: "eslint", name: "audit" })).toBeUndefined();
    expect(artifactOf({ tool: "knip", name: "install --frozen-lockfile" })).toBeUndefined();
  });

  it("lists every optional artifact once, in name order by producer layer", () => {
    expect(optionalInputs()).toEqual([
      { artifact: "astro-check-json", from: "hygiene" },
      { artifact: "attw-json", from: "hygiene" },
      { artifact: "audit-json", from: "hygiene" },
      { artifact: "dependency-cruiser-json", from: "hygiene" },
      { artifact: "install-json", from: "hygiene" },
      { artifact: "publint-json", from: "hygiene" },
      { artifact: "stylelint-json", from: "hygiene" },
      { artifact: "axe-report", from: "build-output" },
      { artifact: "bytes-json", from: "build-output" },
      { artifact: "html-report", from: "build-output" },
      { artifact: "render-report", from: "build-output" },
      { artifact: "route-bytes-json", from: "build-output" },
    ]);
  });

  it("reads a motion rule from gate 6's render report", () => {
    expect(artifactOf({ tool: "motion", name: "motion" })).toBe("render-report");
  });
  it("reads a contrast rule from gate 6's render report", () => {
    expect(artifactOf({ tool: "contrast", name: "contrast" })).toBe("render-report");
  });
  it("registers the reader of each tool the catalog's laws name that one reads, and no other", () => {
    expect([...defaultReaders().keys()]).toEqual([
      "astro-check",
      "attw",
      "axe",
      "bun",
      "bytes",
      "contrast",
      "dependency-cruiser",
      "eslint",
      "focus",
      "html-validate",
      "knip",
      "lock",
      "motion",
      "publint",
      "reflow",
      "route-bytes",
      "secretlint",
      "stylelint",
      "tsc",
    ]);
  });
});
