import { describe, expect, it } from "vitest";
import { isSeq, parseDocument } from "yaml";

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

  it("get hands back a list as its own node, to be amended in place, and a scalar as no list", () => {
    const doc = parseDocument("survivors:\n  - a\n");
    const list = doc.get("survivors");
    expect(isSeq(list)).toBe(true);
    if (isSeq(list)) list.items.push(doc.createNode("b"));
    expect(String(doc)).toBe("survivors:\n  - a\n  - b\n");
    for (const text of ["survivors:\n", "survivors: none\n"]) {
      expect(isSeq(parseDocument(text).get("survivors"))).toBe(false);
    }
  });

  it("what it read is what it writes back, comments and all", () => {
    const text = "# kept\nversion: 1\nsurvivors:\n  - file: a.ts # kept too\n";
    expect(String(parseDocument(text))).toBe(text);
  });
});
