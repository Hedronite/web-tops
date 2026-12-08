import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isRecord } from "../hygiene/tooling.ts";
const KIT = resolve(import.meta.dirname, "../../..");
import { axeRulesFor, lawOfAxeRule, UNMAPPED_AXE_RULES } from "./scope.ts";
/** axe's own catalogue, loaded from the package the layer runs, not from a copy of its list. */
/** axe-core is the package @axe-core/playwright already installs: the catalogue is read through its own require. */
const loaded: unknown = createRequire(
  join(KIT, "node_modules", "@axe-core", "playwright", "package.json"),
)("axe-core");
const getRules = (): unknown => {
  if (!isRecord(loaded)) throw new Error("axe-core did not load");
  const get = loaded["getRules"];
  if (typeof get !== "function") throw new Error("axe-core has no getRules()");
  return Reflect.apply(get, loaded, []);
};
const ruleIdOf = (rule: unknown): string => {
  if (!isRecord(rule) || typeof rule["ruleId"] !== "string") {
    throw new Error("an axe-core rule has no ruleId");
  }
  return rule["ruleId"];
};
/** Every rule id the installed axe-core ships. */
function catalogue(): readonly string[] {
  const rules = getRules();
  if (!Array.isArray(rules)) throw new Error("axe-core getRules() is not a list");
  return rules.map(ruleIdOf);
}
const LAWS = ["W-21", "W-22", "W-42", "W-44"] as const;
const oneRuleLaw = (rule: string): boolean => {
  const law = lawOfAxeRule(rule);
  return law !== undefined && LAWS.includes(law);
};
const OVERRIDING = ["W-22", "W-42", "W-44"] as const;
describe("the axe rule mapping", () => {
  it("gives every installed rule exactly one law, or names it unmapped", () => {
    const rules = catalogue();
    expect(rules.length).toBeGreaterThan(100);
    expect(new Set(rules).size).toBe(rules.length);
    const mapped = rules.filter((rule) => !UNMAPPED_AXE_RULES.has(rule));
    expect(mapped.length + UNMAPPED_AXE_RULES.size).toBe(rules.length);
    expect(mapped.every(oneRuleLaw)).toBe(true);
    expect(UNMAPPED_AXE_RULES.size).toBeGreaterThan(0);
  });
  it("names only real catalogue rules, and only once", () => {
    const rules = catalogue();
    for (const rule of UNMAPPED_AXE_RULES) expect(rules, rule).toContain(rule);
    for (const law of OVERRIDING) {
      expect(axeRulesFor(law).length, law).toBeGreaterThan(0);
      for (const rule of axeRulesFor(law)) expect(rules, rule).toContain(rule);
    }
    const named = [...OVERRIDING.flatMap((law) => axeRulesFor(law)), ...UNMAPPED_AXE_RULES];
    expect(new Set(named).size).toBe(named.length);
  });
  it("gives a contrast rule to W-42 and a semantic rule to W-22, never both", () => {
    for (const rule of ["color-contrast", "color-contrast-enhanced"]) {
      expect(lawOfAxeRule(rule)).toBe("W-42");
      expect(axeRulesFor("W-22")).not.toContain(rule);
    }
    for (const rule of ["image-alt", "label", "button-name", "link-name"]) {
      expect(lawOfAxeRule(rule)).toBe("W-22");
      expect(axeRulesFor("W-42")).not.toContain(rule);
    }
    expect(lawOfAxeRule("target-size")).toBe("W-44");
    expect(lawOfAxeRule("meta-viewport")).toBe("W-21");
  });
  it("names the best-practice review items axe does not judge as unmapped", () => {
    for (const rule of ["frame-tested", "hidden-content"]) {
      expect(UNMAPPED_AXE_RULES.has(rule)).toBe(true);
      expect(lawOfAxeRule(rule)).toBeUndefined();
    }
  });
  it("maps a rule no catalogue entry names to W-21 rather than dropping it", () => {
    expect(lawOfAxeRule("a-rule-axe-ships-later")).toBe("W-21");
  });
});
