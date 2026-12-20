import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { motionAllowProblems } from "./motion-allow.ts";
const KIT = resolve(import.meta.dirname, "../../..");
const made: string[] = [];
afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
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
  it("accepts entries when Playwright is absent instead of launching a browser", async () => {
    const problems = await motionAllowProblems("/no-playwright-here", [entry(".spinner")]);
    expect(problems).toEqual([]);
  });

  it("asks Chromium through a root-hoisted Playwright from a member with no node_modules", async () => {
    const root = mkdtempSync(join(tmpdir(), "wt-motion-hoisted-"));
    made.push(root);
    const member = join(root, "packages", "a");
    mkdirSync(member, { recursive: true });
    symlinkSync(join(KIT, "node_modules"), join(root, "node_modules"));
    const problems = await motionAllowProblems(member, [entry(".spinner"), entry(".spin[")]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('motion_allow[1].selector: ".spin["');
  }, 120_000);

  it("asks Chromium itself, and names what it refuses", async () => {
    const problems = await motionAllowProblems(KIT, [
      entry(".spinner"),
      entry(".spin["),
      entry(":not("),
    ]);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain('layers.rendered.motion_allow[1].selector: ".spin["');
    expect(problems[0]).toContain("is not a CSS selector (");
    expect(problems[1]).toContain('motion_allow[2].selector: ":not("');
  }, 120_000);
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
