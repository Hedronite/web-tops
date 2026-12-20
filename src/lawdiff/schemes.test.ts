import { describe, expect, it } from "vitest";
import { PROTOCOL } from "../config/protocol.ts";
import { parseConfig } from "../config/validate.ts";
import type { WebTopsConfig } from "../config/types.ts";
import { settingsOf } from "./settings.ts";

function config(schemes: string): WebTopsConfig {
  const read = parseConfig(
    `protocol: "${PROTOCOL}"\nversion: "1"\npackage: fixture\nclass: astro-site\nlayers:\n  themes:\n    switch: { mechanism: attribute, name: data-preset }\n    schemes: ${schemes}\n`,
  );
  if (!read.ok) throw new Error(JSON.stringify(read.problems));
  return read.value;
}

describe("theme scheme settings in law-diff", () => {
  it("lists plain schemes and object schemes by their resolved ids", () => {
    const values = settingsOf(
      config(
        "[legacy, { value: neutral, color_scheme: light }, { value: neutral, color_scheme: dark }, { value: alt, color_scheme: dark, id: custom }]",
      ),
    ).values;
    expect([...values.keys()].filter((key) => key.startsWith("themes scheme "))).toEqual([
      "themes scheme legacy",
      "themes scheme neutral-light",
      "themes scheme neutral-dark",
      "themes scheme custom",
    ]);
  });

  it("leaves plain-scheme law-diff settings unchanged", () => {
    const values = settingsOf(config("[light, dark]")).values;
    expect([...values.keys()].filter((key) => key.startsWith("themes scheme "))).toEqual([
      "themes scheme light",
      "themes scheme dark",
    ]);
  });
});
