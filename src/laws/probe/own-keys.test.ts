import { describe, expect, it } from "vitest";
import { lawsOfClass } from "./catalog.ts";
describe("a scoped proof named for a prototype member", () => {
  it("is kept unless the law scopes it away, and never throws", () => {
    const law = {
      id: "W-1",
      title: "t",
      kind: "eslint",
      proofs: ["toString", "constructor", "__proto__"],
      scoped: {},
    };
    expect(lawsOfClass([law], "ts-library")[0]?.proofs).toEqual([
      "toString",
      "constructor",
      "__proto__",
    ]);
  });
});
