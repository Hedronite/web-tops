import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";

/**
 * The ledger's rewrite parses its text with the `yaml` library's defaults. These pin what it relies on, so an upgrade
 * that changed a default fails here.
 */
describe("the yaml library's defaults the ledger's rewrite relies on", () => {
  it("a key given twice is an error", () => {
    expect(parseDocument("a: 1\na: 2\n").errors.map((error) => error.code)).toEqual([
      "DUPLICATE_KEY",
    ]);
  });

  it("a merge key is a key like any other, and merges nothing", () => {
    expect(parseDocument("base: &b { x: 1 }\nuse:\n  <<: *b\n").toJS()).toEqual({
      base: { x: 1 },
      use: { "<<": { x: 1 } },
    });
  });

  it("what it read is what it writes back, comments and all", () => {
    const text = "# kept\nversion: 1\nsurvivors:\n  - file: a.ts # kept too\n";
    expect(String(parseDocument(text))).toBe(text);
  });
});
