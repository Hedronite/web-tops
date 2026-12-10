import { PROTOCOL } from "./protocol.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_EXEMPT } from "./rendered.ts";
import { toGateConfig } from "../gate/adapter.ts";
import { fixture, get } from "./test-support.ts";
import { loadConfig, parseConfig } from "./validate.ts";

const spec = readFileSync(join(import.meta.dirname, "../../WEB_TOPS.md"), "utf8");

describe("G3c: layers.rendered and layers.themes have reserved shapes", () => {
  it("validates a config that sets every key of both", () => {
    const loaded = loadConfig(fixture("valid/rendered-themes.yaml"));
    expect(loaded.ok).toBe(true);
    const layers = get(get(loaded, "value"), "layers");
    expect(get(get(layers, "rendered"), "widths")).toEqual([1280, 768, 320]);
    expect(get(get(get(layers, "themes"), "switch"), "mechanism")).toBe("attribute");
  });

  it("validates an exempt selector list, and refuses an entry without a reason or with a blank selector", () => {
    const head = 'protocol: "' + PROTOCOL + '"\nversion: "1"\npackage: p\nclass: astro-site\n';
    const entry = (selector: string, reason?: string): string =>
      `layers:\n  rendered:\n    exempt: [{ selector: "${selector}"${reason === undefined ? "" : `, reason: "${reason}"`} }]\n`;
    expect(parseConfig(`${head}${entry(".map", "a map is two-dimensional")}`).ok).toBe(true);
    expect(parseConfig(`${head}${entry(".map")}`).ok).toBe(false);
    expect(parseConfig(`${head}${entry(" ", "a map is two-dimensional")}`).ok).toBe(false);
  });

  it("leaves the shapes optional: a bare `enabled` entry still validates", () => {
    const head = 'protocol: "' + PROTOCOL + '"\nversion: "1"\npackage: p\nclass: astro-site\n';
    expect(parseConfig(`${head}layers: { rendered: {}, themes: { enabled: true } }\n`).ok).toBe(
      true,
    );
  });

  it("reaches the gate as the render matrix and the theme axis, and leaves both out when undeclared", () => {
    const head =
      'protocol: "' + PROTOCOL + '"\nversion: "1"\npackage: p\nclass: astro-site\nenforce: hard\n';
    const bare = parseConfig(head);
    const shaped = loadConfig(fixture("valid/rendered-themes.yaml"));
    expect(bare.ok && shaped.ok).toBe(true);
    if (!bare.ok || !shaped.ok) return;
    const undeclared = toGateConfig(bare.value, { dependsOnAstro: true });
    expect(undeclared.rendered).toBeUndefined();
    expect(undeclared.themes).toBeUndefined();
    const declared = toGateConfig(shaped.value, { dependsOnAstro: true });
    expect(declared.rendered).toStrictEqual({
      routes: ["/", "/docs/"],
      widths: [1280, 768, 320],
      reducedMotion: true,
      motionAllow: [],
      exempt: DEFAULT_EXEMPT,
    });
    expect(declared.themes).toStrictEqual({
      mechanism: "attribute",
      name: "data-theme",
      schemes: ["light", "dark"],
      tokens: ["--color-bg", "--color-fg"],
    });
  });

  it("carries no axis a project did not declare: no routes, widths, reduced pass or tokens of its own", () => {
    const head =
      'protocol: "' + PROTOCOL + '"\nversion: "1"\npackage: p\nclass: web-app\nenforce: hard\n';
    const loaded = parseConfig(
      `${head}layers:\n  rendered: { enabled: true }\n  themes: { switch: { mechanism: media, name: color-scheme }, schemes: [light, dark] }\n`,
    );
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const config = toGateConfig(loaded.value, { dependsOnAstro: false });
    expect(config.rendered).toStrictEqual({
      reducedMotion: false,
      motionAllow: [],
      exempt: DEFAULT_EXEMPT,
    });
    expect(config.themes).toStrictEqual({
      mechanism: "media",
      name: "color-scheme",
      schemes: ["light", "dark"],
    });
  });

  it.each(["skip_private", "routes", "widths", "reduced_motion", "mechanism", "schemes", "tokens"])(
    "section 9 names %s",
    (key) => {
      const section9 = spec.slice(spec.indexOf("## 9."), spec.indexOf("## 10."));
      expect(section9).toContain(key);
    },
  );

  it.each(["skip_private", "routes", "widths", "reduced_motion", "mechanism", "schemes", "tokens"])(
    "the section 18 sketch names %s",
    (key) => {
      const section18 = spec.slice(spec.indexOf("## 18."), spec.indexOf("## 19."));
      expect(section18).toContain(key);
    },
  );
});
