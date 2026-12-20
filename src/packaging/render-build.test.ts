import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { REAL_TOOL_TIMEOUT } from "../gate/test-support-timeouts.ts";
import { ensureBuilt } from "./test-support.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const OUT = join(ROOT, "dist/render");
const HELPERS = ["colour", "frames", "motion", "region", "settle", "walk"] as const;
const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;

describe.skipIf(insideStryker)("G0: the render driver helpers build to dist/render as JS", () => {
  beforeAll(() => {
    ensureBuilt();
  }, REAL_TOOL_TIMEOUT);

  it("emits one JS file per helper, with no declaration or .ts import specifier", () => {
    for (const name of HELPERS) {
      const file = join(OUT, `${name}.js`);
      expect(existsSync(file), file).toBe(true);
      expect(existsSync(join(OUT, `${name}.d.ts`)), `${name}.d.ts`).toBe(false);
      const text = readFileSync(file, "utf8");
      expect(text, name).not.toMatch(/(?:from|import\()\s*["'][^"']*\.ts["']/u);
    }
    expect(readFileSync(join(OUT, "motion.js"), "utf8")).toContain("./region.js");
  });
});
