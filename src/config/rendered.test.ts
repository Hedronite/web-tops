import { describe, expect, it } from "vitest";
import { DEFAULT_EXEMPT, exemptSelectors } from "./rendered.ts";
describe("G2 the exempt selectors of W-46", () => {
  it("are the protocol's defaults when a project declares none: a table and code", () => {
    expect(exemptSelectors(undefined)).toEqual(DEFAULT_EXEMPT);
    expect(DEFAULT_EXEMPT.map((entry) => entry.selector)).toEqual(["table", "pre", "code"]);
    expect(DEFAULT_EXEMPT.every((entry) => entry.reason.length > 0)).toBe(true);
  });
  it("put a project's own first, keep its reason for a default it re-reasons, and name each selector once", () => {
    const declared = [
      { selector: ".map", reason: "a map is a two-dimensional region (WCAG 1.4.10)" },
      { selector: "table", reason: "prices never wrap" },
    ];
    const merged = exemptSelectors(declared);
    expect(merged.map((entry) => entry.selector)).toEqual([".map", "table", "pre", "code"]);
    expect(merged[1]?.reason).toBe("prices never wrap");
    expect(merged).toHaveLength(4);
  });
});
