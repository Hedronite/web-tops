import { describe, expect, it } from "vitest";
import { checkEnvironment } from "./environment.ts";

/** Section 2: the gate refuses a Bun below 1.4.0, read by numeric component and never by character. */

describe("the runtime the gate needs", () => {
  it("refuses a Bun below 1.4.0, naming it and the floor", () => {
    expect(checkEnvironment({ bun: "1.3.9" })).toEqual(["Bun 1.3.9 is below 1.4.0"]);
    expect(checkEnvironment({ bun: "0.9.9" })).toHaveLength(1);
  });

  it("takes the floor and anything above it, by numeric component rather than by character", () => {
    for (const bun of [
      "1.4.0",
      "1.4",
      "1.4.0-beta.1",
      "1.4.0.1",
      "1.5",
      "1.10.0",
      "1.12.3",
      "2.0.0",
      "10.0.0",
    ]) {
      expect(checkEnvironment({ bun }), bun).toEqual([]);
    }
  });

  it("reads a version that stops before the floor's last component as that component being zero", () => {
    expect(checkEnvironment({ bun: "1" })).toHaveLength(1);
    expect(checkEnvironment({ bun: "1.3" })).toHaveLength(1);
  });

  it("says nothing when the gate does not run under Bun", () => {
    expect(checkEnvironment({})).toEqual([]);
  });
});
