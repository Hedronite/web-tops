import { describe, expect, it } from "vitest";
import { knipOf } from "./knip.ts";
import { at } from "./settings.ts";
const NAMES = ["toString", "constructor", "__proto__"] as const;
describe("a settings path named for a prototype member", () => {
  it("is absent unless the config holds it, and an own __proto__ is read", () => {
    for (const name of NAMES) {
      expect(at({}, name), name).toBeUndefined();
      expect(at({ a: {} }, `a.${name}`), name).toBeUndefined();
    }
    const own = Object.fromEntries([["__proto__", 42]]);
    expect(at(own, "__proto__")).toBe(42);
    expect(at({ a: Object.fromEntries([["constructor", 7]]) }, "a.constructor")).toBe(7);
    // A string has own keys (its indices and length), and is still no record.
    expect(at("abc", "length")).toBeUndefined();
    expect(at("abc", "0")).toBeUndefined();
  });
});
describe("a knip rule named for a prototype member", () => {
  it("is a rule the config sets, with its own level", () => {
    const config = {
      rules: Object.fromEntries([
        ["toString", "error"],
        ["constructor", "warn"],
        ["__proto__", "off"],
      ]),
    };
    const entries = knipOf(config).values;
    expect(entries.get("rules toString")).toBeDefined();
    expect(entries.get("rules constructor")).toBeDefined();
    expect(entries.get("rules __proto__")).toBeDefined();
  });
});
