import { describe, expect, it } from "vitest";
import { contractOf, contractProblems, resolveScheme } from "./theme-contract.ts";
import { runSemanticChecks } from "./semantic.ts";
import { parseConfig } from "./validate.ts";
import { PROTOCOL } from "./protocol.ts";

const HEAD = `protocol: "${PROTOCOL}"\nversion: "1"\npackage: fixture\nclass: astro-site\n`;

function parsed(extra: string) {
  const read = parseConfig(`${HEAD}${extra}`);
  if (!read.ok) throw new Error(JSON.stringify(read.problems));
  return read.value;
}

function themes(schemes: string): string {
  return `layers:\n  themes:\n    switch: { mechanism: attribute, name: data-preset }\n    schemes: ${schemes}\n`;
}

describe("layers.themes scheme entries", () => {
  it("accepts plain strings and object schemes together", () => {
    const config = parsed(
      themes(
        "[legacy, { value: neutral, color_scheme: light }, { value: neutral, color_scheme: dark, id: night }]",
      ),
    );
    expect(config.layers?.themes?.schemes).toEqual([
      "legacy",
      { value: "neutral", color_scheme: "light" },
      { value: "neutral", color_scheme: "dark", id: "night" },
    ]);
  });

  it.each([
    "[{ value: neutral }]",
    "[{ value: neutral, color_scheme: sepia }]",
    "[{ value: neutral, color_scheme: dark, extra: true }]",
    "[{ value: neutral, color_scheme: dark, id: '   ' }]",
    "[{ value: neutral, color_scheme: dark }, { value: neutral, color_scheme: dark }]",
  ])("refuses malformed or exact-duplicate scheme %s", (schemes) => {
    expect(parseConfig(`${HEAD}${themes(schemes)}`).ok).toBe(false);
  });

  it("resolves plain and object ids, defaulting objects to value-color_scheme", () => {
    expect(resolveScheme("light")).toEqual({ id: "light", value: "light" });
    expect(resolveScheme({ value: "neutral", color_scheme: "dark" })).toEqual({
      id: "neutral-dark",
      value: "neutral",
      colorScheme: "dark",
    });
    expect(resolveScheme({ value: "neutral", color_scheme: "light", id: "day" })).toEqual({
      id: "day",
      value: "neutral",
      colorScheme: "light",
    });
  });

  it("exposes resolved schemes through the contract", () => {
    const config = parsed(themes("[legacy, { value: neutral, color_scheme: dark }]"));
    expect(contractOf(config)?.schemes).toEqual([
      { id: "legacy", value: "legacy" },
      { id: "neutral-dark", value: "neutral", colorScheme: "dark" },
    ]);
  });

  it("rejects duplicate resolved ids across plain and object entries", () => {
    const config = parsed(themes("[neutral-dark, { value: neutral, color_scheme: dark }]"));
    expect(contractProblems(config)).toEqual([
      {
        pointer: "/layers/themes/schemes/1",
        message: 'scheme id "neutral-dark" duplicates earlier scheme 0 (section 7)',
      },
    ]);
    const explicit = parsed(
      themes(
        "[one, { value: a, color_scheme: light, id: same }, { value: b, color_scheme: dark, id: same }]",
      ),
    );
    expect(contractProblems(explicit)).toEqual([
      {
        pointer: "/layers/themes/schemes/2",
        message: 'scheme id "same" duplicates earlier scheme 1 (section 7)',
      },
    ]);
  });

  it("allows one DOM value with two color schemes when their resolved ids differ", () => {
    const config = parsed(
      themes("[{ value: neutral, color_scheme: light }, { value: neutral, color_scheme: dark }]"),
    );
    expect(contractProblems(config)).toEqual([]);
    expect(contractOf(config)?.schemes.map((entry) => entry.id)).toEqual([
      "neutral-light",
      "neutral-dark",
    ]);
  });

  it("rejects an object color_scheme under mechanism media, while plain media schemes stay valid", () => {
    const objectUnderMedia = parsed(
      "layers:\n  themes:\n    switch: { mechanism: media, name: color-scheme }\n    schemes: [light, { value: neutral, color_scheme: dark }]\n",
    );
    expect(runSemanticChecks(objectUnderMedia, { cwd: "/tmp", today: "2026-12-20" })).toEqual([
      {
        pointer: "/layers/themes/schemes/1",
        message:
          "a scheme object with color_scheme needs switch mechanism attribute or class, not media (section 7)",
      },
    ]);
    const plainMedia = parsed(
      "layers:\n  themes:\n    switch: { mechanism: media, name: color-scheme }\n    schemes: [light, dark]\n",
    );
    expect(runSemanticChecks(plainMedia, { cwd: "/tmp", today: "2026-12-20" })).toEqual([]);
  });

  it("keeps contractProblems free of scheme errors when the themes layer is off or incomplete", () => {
    const off = parsed(
      "layers:\n  themes:\n    enabled: false\n    reason: none\n    schemes: [light]\n",
    );
    expect(contractProblems(off)).toEqual([]);
    const missingSwitch = parsed("layers:\n  themes:\n    schemes: [light]\n");
    expect(contractProblems(missingSwitch).map((problem) => problem.pointer)).toEqual([
      "/layers/themes/switch",
    ]);
  });
});
