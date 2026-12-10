import { describe, expect, it } from "vitest";
import { matchesGlob } from "./glob.ts";

/** The globs section 6.1 and `gates.coverage.exclude` use: `**`, `*`, `?`, `{a,b}`, `[abc]` and `?(a|b)`. */

describe("G4c glob: the subset the coverage scope reads", () => {
  it.each([
    ["src/**/*.{ts,tsx}", "src/a.ts", true],
    ["src/**/*.{ts,tsx}", "src/ui/deep/b.tsx", true],
    ["src/**/*.{ts,tsx}", "src/a.js", false],
    ["src/**/*.{ts,tsx}", "lib/a.ts", false],
    ["src/**/*.{ts,tsx}", "other/src/a.ts", false],
    ["src/**/*.{ts,tsx}", "src/a.tsx.map", false],
    ["**/*.d.ts", "src/types.d.ts", true],
    ["**/*.d.ts", "types.d.ts", true],
    ["**/*.d.ts", "src/types.ts", false],
    ["**/*.{test,spec}.?(c|m)[jt]s?(x)", "src/a.test.ts", true],
    ["**/*.{test,spec}.?(c|m)[jt]s?(x)", "src/a.spec.tsx", true],
    ["**/*.{test,spec}.?(c|m)[jt]s?(x)", "src/a.test.mjs", true],
    ["**/*.{test,spec}.?(c|m)[jt]s?(x)", "src/a.test.cts", true],
    ["**/*.{test,spec}.?(c|m)[jt]s?(x)", "src/a.test.py", false],
    ["**/*.{test,spec}.?(c|m)[jt]s?(x)", "src/a.tests.ts", false],
    ["**/__tests__/**", "src/__tests__/x.ts", true],
    ["**/__tests__/**", "src/x.ts", false],
    ["**/node_modules/**", "node_modules/p/i.js", true],
    ["**/*.config.*", "vite.config.ts", true],
    ["**/*.config.*", "src/app.config.ts", true],
    ["**/.*rc.*", ".eslintrc.cjs", true],
    ["**/.*rc.*", "src/.eslintrc.cjs", true],
    ["src/gen/**", "src/gen/g.ts", true],
    ["src/gen/**", "src/gen/deep/g.ts", true],
    ["src/gen/**", "src/generated/g.ts", false],
    ["src/gen/**", "lib/src/gen/g.ts", false],
    ["src/*.ts", "src/a.ts", true],
    ["src/*.ts", "src/deep/a.ts", false],
    ["src/?.ts", "src/a.ts", true],
    ["src/?.ts", "src/ab.ts", false],
    ["src/[ab].ts", "src/a.ts", true],
    ["src/[ab].ts", "src/c.ts", false],
    ["src/a+b.ts", "src/a+b.ts", true],
    ["src/a.ts", "src/aXts", false],
    ["{src,lib}/**/*.ts", "lib/a/b.ts", true],
    ["{src,lib}/**/*.ts", "app/a.ts", false],
  ])("%s on %s is %s", (glob, path, expected) => {
    expect(matchesGlob(path, glob)).toBe(expected);
  });

  it("treats a glob character in a path literally when it is escaped by being a regex special", () => {
    expect(matchesGlob("src/(a).ts", "src/(a).ts")).toBe(true);
    expect(matchesGlob("src/a|b.ts", "src/a|b.ts")).toBe(true);
    expect(matchesGlob("src/aXb.ts", "src/a|b.ts")).toBe(false);
    expect(matchesGlob("src/$a.ts", "src/$a.ts")).toBe(true);
  });

  it("splits an optional group on its bars, so each alternative may be longer than one character", () => {
    expect(matchesGlob("x.bc", "x.?(a|bc)")).toBe(true);
    expect(matchesGlob("x.b", "x.?(a|bc)")).toBe(false);
  });

  it("matches a character outside the Basic Multilingual Plane as one character", () => {
    expect(matchesGlob("src/\u{1F600}.ts", "src/?.ts")).toBe(true);
  });

  it("splits alternatives only on top-level commas, past nested braces and groups", () => {
    expect(matchesGlob("b", "{a,{b,c}}")).toBe(true);
    expect(matchesGlob("d", "{a,{b,c},d}")).toBe(true);
    expect(matchesGlob("b,c", "{a,?(b,c)}")).toBe(true);
    expect(matchesGlob("y", "{?(x),y}")).toBe(true);
    expect(matchesGlob("b", "{a,{b,?(c,d)}}")).toBe(true);
  });

  it("makes exactly the alternatives the braces name, and no other", () => {
    expect(matchesGlob("Stryker was here", "{a,b}")).toBe(false);
  });

  it("starts a character class at its own bracket, even after a closing one", () => {
    expect(matchesGlob("x]a", "x][ab]")).toBe(true);
  });

  it("does not treat an unclosed brace or group as a pattern", () => {
    expect(matchesGlob("src/{a.ts", "src/{a.ts")).toBe(true);
    expect(matchesGlob("src/x(a.ts", "src/?(a.ts")).toBe(true);
  });
});

describe("G4c glob: commas inside groups, and characters beside a class", () => {
  it.each([
    ["{a,{b,c},d}", "b", true],
    ["{a,{b,c},d}", "c", true],
    ["{a,{b,c},d}", "bc", false],
    ["{a,{?(b,c)},d}", "b,c", true],
    ["{a,?(b,c),d}", "b,c", true],
    ["{a,?(b,c),d}", "b", false],
    ["foo?(bar|baz).ts", "foo.ts", true],
    ["foo?(bar|baz).ts", "foobar.ts", true],
    ["foo?(bar|baz).ts", "foobaz.ts", true],
    ["foo?(bar|baz).ts", "foo|bar.ts", false],
    ["a][b]", "a]b", true],
    ["a][b]", "a]c", false],
  ])("%s on %s is %s", (glob, path, expected) => {
    expect(matchesGlob(path, glob)).toBe(expected);
  });
});
describe("G4c glob: nesting, and a path it does not name", () => {
  it.each([
    ["{a,b{c,d}}", "a", true],
    ["{a,b{c,d}}", "bc", true],
    ["{a,b{c,d}}", "bd", true],
    ["{a,b{c,d}}", "bx", false],
    ["{a,(b,c)d}", "a", true],
    ["{(b,c),d}", "(b,c)", true],
    ["{(b,c),d}", "d", true],
    ["{(b,c),d}", "c", false],
    ["{a,(b,c)d}", "(b,c)d", true],
    ["{a,(b,c)d}", "bd", false],
    ["?(a|b)", "a", true],
    ["?(a|b)", "b", true],
    ["?(a|b)", "ab", false],
    ["**/*.{test,spec}.?(c|m)[jt]s?(x)", "src/a.test.cjs", true],
  ])("%s on %s is %s", (glob, path, expected) => {
    expect(matchesGlob(path, glob)).toBe(expected);
  });
  it("does not name a path the glob never wrote", () => {
    expect(matchesGlob("Stryker was here", "{a,b}")).toBe(false);
  });
  it("reads one code point for `?`, not one UTF-16 unit", () => {
    expect(matchesGlob("😀", "?")).toBe(true);
  });
});
