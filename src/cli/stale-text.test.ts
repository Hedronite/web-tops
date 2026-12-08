import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
/**
 * No tracked file may promise that work lands in a milestone this tree has finished (M1 to M5): the sweep that
 * retired those promises is pinned here, so a new "lands in M5" cannot creep back in. History (a change measured in
 * M2.5, a decision resolved in M2) is not a promise and is left alone.
 */
const root = resolve(import.meta.dirname, "../..");
const PROMISES: readonly RegExp[] = [
  /\b(?:lands?|ships?|arrives?|comes?)\s+(?:in|with|after|by)\s+M[1-5]\b/iu,
  /\bM[1-5]'s\b[^.\n]{0,60}\b(?:lands?|ships?|arrives?)\b/iu,
  /\b(?:until|not yet|future|reserved for|deferred (?:to|until)|later)\b[^.\n]{0,60}\bM[1-5]\b/iu,
  /\bread\s+from\s+M[1-5]\b/iu,
  /\bjudged\s+once\s+M[1-5]\b/iu,
  /\b(?:gets?|will get)\s+a\s+reader\s+in\s+M[1-5]\b/iu,
  /\bnot\s+built\s+yet\b/iu,
  /\bonce\s+M[1-5]\b/iu,
  /\breason:\s*["']?M[1-5]\b/u,
  /\boff\(["']M[1-5]\b/u,
];
/** One tracked file's text, or nothing when it is not text: a binary is skipped, never guessed at. */
function textOf(name: string): readonly (readonly [string, string])[] {
  try {
    return [[name, readFileSync(join(root, name), "utf8")]];
  } catch {
    return [];
  }
}
/** Every tracked file's text, one entry per file that is text. */
function trackedText(): readonly (readonly [string, string])[] {
  const listed = spawnSync("git", ["ls-files", "-z"], { cwd: root, encoding: "buffer" });
  expect(listed.status, String(listed.stderr)).toBe(0);
  const names = listed.stdout
    .toString("utf8")
    .split("\0")
    .filter((name) => name !== "" && name !== "src/cli/stale-text.test.ts");
  return names.flatMap(textOf);
}
/** One file's lines that promise future work, worded as `file:line: text`. */
function promised(name: string, text: string): readonly string[] {
  return text
    .split("\n")
    .flatMap((line, at) =>
      PROMISES.some((pattern) => pattern.test(line))
        ? [`${name}:${String(at + 1)}: ${line.trim()}`]
        : [],
    );
}
describe("no tracked file promises work in a finished milestone", () => {
  it("finds no promise that work lands in M1 to M5", () => {
    const found = trackedText().flatMap(([name, text]) => promised(name, text));
    expect(found.join("\n")).toBe("");
  });
});
