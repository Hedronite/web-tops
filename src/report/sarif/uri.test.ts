import { describe, expect, it } from "vitest";
import { sanitizeUri, scrubText } from "./uri.ts";

describe("SARIF URI sanitization", () => {
  it("normalizes slashes, trims whitespace, and strips leading ./ prefixes", () => {
    expect(sanitizeUri("  ././src\\cli\\report.ts ")).toBe("src/cli/report.ts");
    expect(sanitizeUri("src/index.ts")).toBe("src/index.ts");
    expect(sanitizeUri("docs/C:/note.ts")).toBe("docs/C:/note.ts");
  });

  it("rejects null, empty, absolute, and parent-traversal paths", () => {
    expect(sanitizeUri(null)).toBeUndefined();
    expect(sanitizeUri("")).toBeUndefined();
    expect(sanitizeUri("   ")).toBeUndefined();
    expect(sanitizeUri("/Users/example/repo/src/a.ts")).toBeUndefined();
    expect(sanitizeUri("C:\\repo\\src\\a.ts")).toBeUndefined();
    expect(sanitizeUri("D:/repo/src/a.ts")).toBeUndefined();
    expect(sanitizeUri("../secret/a.ts")).toBeUndefined();
    expect(sanitizeUri("src/../secret.ts")).toBeUndefined();
  });

  it("prefixes workspace memberRoot without double-prefixing and ignores unsafe or dot roots", () => {
    expect(sanitizeUri("src/a.ts", "packages/cli")).toBe("packages/cli/src/a.ts");
    expect(sanitizeUri("src/a.ts", "./packages/cli///")).toBe("packages/cli/src/a.ts");
    expect(sanitizeUri("packages/cli/src/a.ts", "packages/cli")).toBe("packages/cli/src/a.ts");
    expect(sanitizeUri("packages/cli", "packages/cli")).toBe("packages/cli");
    expect(sanitizeUri("src/a.ts", ".")).toBe("src/a.ts");
    expect(sanitizeUri("src/a.ts", "../escape")).toBe("src/a.ts");
  });
});

describe("SARIF message path scrubbing", () => {
  it("redacts POSIX and Windows local absolute paths while preserving relative text", () => {
    expect(scrubText("failed at /Users/someone/work/src/a.ts:12")).toBe("failed at <path>:12");
    expect(scrubText("see /home/runner/work/app/index.js; also /tmp/foo.json")).toBe(
      "see <path>; also <path>",
    );
    expect(scrubText("win C:\\Users\\dev\\repo\\src\\b.ts failed")).toBe("win <path> failed");
    expect(scrubText("relative src/a.ts:4 stays")).toBe("relative src/a.ts:4 stays");
  });
});
