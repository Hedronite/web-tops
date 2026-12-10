import { describe, expect, it } from "vitest";
import { publintErrors } from "./package.ts";

describe("the errors publint lists", () => {
  it("are the numbered lines under its Errors heading", () => {
    expect(publintErrors("Errors:\n1. first\n2. second\n")).toEqual(["first", "second"]);
  });

  // U+2028 ends a line for a regular expression but not for the split on "\n". Half a message read as the whole of
  // one would mislead, so such a line is no item, and the caller shows publint's output as it came.
  it("leave out a line that holds a line separator, rather than cut it short", () => {
    expect(publintErrors("Errors:\n1. first half\u2028second half\n")).toEqual([]);
  });
});
