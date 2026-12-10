import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The kit's own mutation cost manifest (WEB_TOPS.md section 6.4). This file reads it as data and imports nothing of the
 * kit, so that a change to it adds nothing to the mutation scope. A manifest the gate could not read would silently
 * weigh by lines again.
 */

const root = resolve(import.meta.dirname, "../..");

const manifest: unknown = JSON.parse(
  readFileSync(join(root, ".web-tops/mutation-costs.json"), "utf8"),
);

function figures(): [string, unknown][] {
  const listed: unknown = Reflect.get(Object(manifest), "mutantsPerLine");
  return typeof listed === "object" && listed !== null ? Object.entries(listed) : [];
}

const isFigure = (value: unknown): boolean =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

describe("the kit's mutation cost manifest", () => {
  it("names its source", () => {
    expect(Reflect.get(Object(manifest), "source")).toMatch(/\S/u);
  });

  it("gives a figure, zero or more, for each file it lists", () => {
    expect(figures().length).toBeGreaterThan(0);
    for (const [file, figure] of figures()) {
      expect(file).toMatch(/^[\w./-]+\.ts$/u);
      expect(isFigure(figure), file).toBe(true);
    }
  });
});
