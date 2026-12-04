import { describe, expect, it } from "vitest";

// TEMPORARY, to be reverted: fails only in the CI shard whose workflow sets the variable.
describe("a planted shard failure", () => {
  it("fails where the workflow plants it", () => {
    expect(process.env["PLANTED_SHARD_FAILURE"] ?? "").not.toBe("1");
  });
});
