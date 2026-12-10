import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CELL_HEIGHT, DEFAULT_WIDTHS } from "./matrix.ts";
import { QUIET_MS, SAMPLE_MS, SETTLE_TIMEOUT_MS, STABLE_SAMPLES } from "./settle.ts";
const spec = readFileSync(join(import.meta.dirname, "../../..", "WEB_TOPS.md"), "utf8");
/** The section's text with line breaks folded, so a sentence can be matched where it wraps. */
const section7 = spec.slice(spec.indexOf("## 7. "), spec.indexOf("## 8. ")).replace(/\s+/gu, " ");
describe("G1 section 7 states the rig and the hosted runner's launch", () => {
  it("pins the cell height, the widths, the settle rule and the theme mechanisms to the code", () => {
    expect(section7).toContain(`Every cell is ${String(CELL_HEIGHT)} CSS px tall`);
    expect(section7).toContain(
      `${String(DEFAULT_WIDTHS[0])} and ${String(DEFAULT_WIDTHS[1])} CSS px`,
    );
    expect(section7).toContain(`the network quiet for ${String(QUIET_MS)} ms`);
    expect(section7).toContain(`unchanged over two samples ${String(SAMPLE_MS)} ms apart`);
    expect(STABLE_SAMPLES).toBe(2);
    expect(section7).toContain(`not settled within ${String(SETTLE_TIMEOUT_MS / 1000)} s`);
    expect(section7).toContain("`<name>-<scheme>`");
    expect(section7).toContain("`offsetLeft`");
    expect(section7).toContain("`prefers-color-scheme`");
  });
  it("says the default launch passes no WebGPU flag, so a hosted runner judges the WebGL 2 path", () => {
    expect(section7).toContain("The default launch passes no WebGPU flag");
    expect(section7).toContain("the WebGL 2 path");
    expect(section7).toContain("`webgl` or `webgpu`");
  });
  it("names the rendered checks as two renders per cell, and the settled pair as what counts", () => {
    expect(section7).toContain("a cell is rendered twice, and only a settled pair counts");
    expect(section7).toContain("two renders that disagree leave the cell `not-evaluated`");
  });
});
