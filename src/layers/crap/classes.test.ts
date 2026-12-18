import { describe, expect, it } from "vitest";
import { crapLayer } from "./index.ts";
describe("the CRAP layer's classes", () => {
  it("names every launch class", () => {
    expect(crapLayer.classes).toEqual([
      "ts-library",
      "ui-components",
      "astro-site",
      "web-app",
      "node-service",
      "cli",
      "workspace-root",
    ]);
  });
});
