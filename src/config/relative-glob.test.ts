import { describe, expect, it } from "vitest";
import { relativeGlobProblem } from "./relative-glob.ts";

const ESCAPES = "must stay inside the project";

describe("configured relative globs", () => {
  it.each([
    "src/**/*.{ts,tsx}",
    "test/**/*.ts",
    "**/*.{test,spec}.?(c|m)[jt]s?(x)",
    "src/file..name.ts",
    "src/A:/not-drive.ts",
    "src/b:file.ts",
    "abc)../x",
    "a}..",
    "src/?()/x.ts",
    "src/?(a|?(b|c))/x.ts",
    "src/{a,{b,c}}/x.ts",
    "src/{a/b,c}/x.ts",
    "src/{a|b}/c.ts",
    "src/?(a|{b|c})/x.ts",
    "src/{a",
    "src/?(a",
  ])("accepts %s", (glob) => {
    expect(relativeGlobProblem(glob)).toBeUndefined();
  });

  it.each([
    "/src/**/*.ts",
    "src/../outside/**",
    "../outside/**",
    "src/..",
    "C:/outside/**",
    "c:/outside/**",
    "src\\gen\\**",
    "src/{..,ok}/**",
    "src/{a,{..,b}}/**",
    "src/?(..|ok)/**",
    "src/?(a|?(..|b))/x",
    "src/.{.,x}/**",
    "?(/abs|ok)/**",
    "src/{a,{..,b},c}/**",
    "src/?(a|?(..|b)|c)/**",
    "src/..?(a)",
  ])("refuses path escape %s", (glob) => {
    expect(relativeGlobProblem(glob)).toContain(ESCAPES);
  });

  it("accepts the exact alternative bound and refuses over it", () => {
    expect(relativeGlobProblem("{a,b}".repeat(6))).toBeUndefined();
    expect(relativeGlobProblem("{a,b}".repeat(7))).toContain("too many alternatives");
    const many = `{${Array.from({ length: 65 }, () => "a").join(",")}}`;
    expect(relativeGlobProblem(many)).toContain("too many alternatives");
    const fit = `{${Array.from({ length: 64 }, () => "a").join(",")}}`;
    expect(relativeGlobProblem(fit)).toBeUndefined();
  });
});
