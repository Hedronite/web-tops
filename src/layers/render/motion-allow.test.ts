import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { motionAllowProblems } from "./motion-allow.ts";
/** A browser run proves the engine check; it is too slow to repeat (R112). */
const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;
const KIT = resolve(import.meta.dirname, "../../..");
const entry = (selector: string) => ({ selector, reason: "a spinner must turn" });
const probe = (answers: Readonly<Record<string, string>>) => {
  const asked: string[] = [];
  return {
    asked,
    ask: (selector: string) => {
      asked.push(selector);
      return Promise.resolve(answers[selector] ?? "");
    },
  };
};
describe("the motion_allow selector check", () => {
  it("names each invalid entry by its place and the engine's own message", async () => {
    const fake = probe({ ".bad(": "SyntaxError: Failed to parse selector" });
    const problems = await motionAllowProblems(
      "/nowhere",
      [entry(".spinner"), entry(".bad(")],
      fake.ask,
    );
    expect(problems).toEqual([
      'layers.rendered.motion_allow[1].selector: ".bad(" is not a CSS selector (SyntaxError: Failed to parse selector)',
    ]);
  });
  it.skipIf(insideStryker)(
    "asks Chromium itself, and names what it refuses",
    async () => {
      const problems = await motionAllowProblems(KIT, [
        entry(".spinner"),
        entry(".spin["),
        entry(":not("),
      ]);
      expect(problems).toHaveLength(2);
      expect(problems[0]).toContain('layers.rendered.motion_allow[1].selector: ".spin["');
      expect(problems[0]).toContain("is not a CSS selector (");
      expect(problems[1]).toContain('motion_allow[2].selector: ":not("');
    },
    120_000,
  );
  it("asks once per entry, and asks nothing when none is declared", async () => {
    const fake = probe({});
    expect(
      await motionAllowProblems("/nowhere", [entry("#a"), entry("#b"), entry("#a")], fake.ask),
    ).toEqual([]);
    expect(fake.asked).toEqual(["#a", "#b", "#a"]);
    const empty = probe({});
    expect(await motionAllowProblems("/nowhere", [], empty.ask)).toEqual([]);
    expect(empty.asked).toEqual([]);
  });
});
