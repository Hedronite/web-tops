import { PROTOCOL } from "../config/protocol.ts";
import { describe, expect, it } from "vitest";
import type { WebTopsConfig } from "../config/types.ts";
import { parseConfig } from "../config/validate.ts";
import { notCompared, settingsOf } from "./settings.ts";

const HEAD = 'protocol: "' + PROTOCOL + '"\nversion: "1"\npackage: fixture\nclass: ts-library\n';
const RENDERED = `layers:
  rendered:
    routes: ["/", "/docs"]
    widths: [1280, 320]
    reduced_motion: true
    exempt: [{ selector: ".map", reason: "a map scrolls" }]
    motion_allow: [{ selector: ".spinner", reason: "a spinner must turn" }]
  themes:
    switch: { mechanism: attribute, name: data-theme }
    schemes: [light, dark]
    tokens: ["--ink", "--paper"]
`;
function config(extra = ""): WebTopsConfig {
  const read = parseConfig(`${HEAD}${extra}`);
  if (!read.ok) throw new Error(JSON.stringify(read.problems));
  return read.value;
}
const rank = (extra: string, key: string): number | undefined =>
  settingsOf(config(extra)).values.get(key)?.rank;
/** The theme switch as law-diff lists it: what it says, and whether a change is for review. */
const switchOf = (extra: string): readonly [string | undefined, boolean | undefined] => {
  const found = settingsOf(config(extra)).values.get("layers.themes.switch");
  return [found?.shown, found?.review];
};
describe("G10: law-diff reads the rendered matrix and the theme contract", () => {
  it("does not list rendered and themes as not compared", () => {
    expect(notCompared()).not.toContain("rendered and themes");
  });

  it("ranks a declared route and width above a removed one", () => {
    expect(rank(RENDERED, "rendered route /docs")).toBe(1);
    expect(rank(RENDERED, "rendered width 320")).toBe(1);
    expect(rank("", "rendered route /docs")).toBeUndefined();
  });
  it("ranks reduced motion on above off", () => {
    expect(rank(RENDERED, "layers.rendered.reduced_motion")).toBe(1);
    const off = RENDERED.replace("reduced_motion: true", "reduced_motion: false");
    expect(rank(off, "layers.rendered.reduced_motion")).toBe(0);
  });
  it("ranks every added exemption and allowed motion below none", () => {
    expect(rank(RENDERED, "layers.rendered.exempt")).toBe(-1);
    expect(rank("", "layers.rendered.exempt")).toBe(0);
    expect(rank(RENDERED, "layers.rendered.motion_allow")).toBe(-1);
  });
  it("ranks an entry that allows seen motion below one that allows only unseen work", () => {
    const seen = "layers.rendered.motion_allow of seen motion";
    const unseen = RENDERED.replace(
      'reason: "a spinner must turn" }',
      'reason: "a spinner must turn", unseen_activity: true }',
    );
    expect(rank(RENDERED, seen)).toBe(-1);
    expect(rank(unseen, seen)).toBe(0);
    expect(rank(unseen, "layers.rendered.motion_allow")).toBe(-1);
    const off = RENDERED.replace('turn" }', 'turn", unseen_activity: false }');
    expect(rank(off, seen)).toBe(-1);
  });
  it("ranks a declared scheme and token above a removed one", () => {
    expect(rank(RENDERED, "themes scheme dark")).toBe(1);
    expect(rank(RENDERED, "themes token --ink")).toBe(1);
  });
  it("lists the theme switch for review, declared or not", () => {
    expect(switchOf(RENDERED)).toEqual(["attribute:data-theme", true]);
    expect(switchOf("")).toEqual(["unset", true]);
  });
});
