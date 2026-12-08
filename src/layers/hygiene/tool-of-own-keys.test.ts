import { describe, expect, it } from "vitest";
import { toolOf } from "./tooling.ts";
describe("a tool named for a prototype member", () => {
  it("is no tool of the kit, so it reads as the kit's own", () => {
    for (const name of ["toString", "constructor", "__proto__"]) {
      expect(toolOf(name), name).toBe("webtops");
    }
  });
});
