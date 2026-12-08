import { describe, expect, it } from "vitest";
import { versionsOf } from "./gate.ts";
describe("the versions the gate is given", () => {
  it("carries Bun only when a Bun version is present", () => {
    expect(versionsOf(undefined)).toEqual({});
    expect(versionsOf("1.4.4")).toEqual({ bun: "1.4.4" });
  });
});
