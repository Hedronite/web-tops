import { describe, expect, it } from "vitest";
import { cfg } from "../../gate/testkit.ts";
import type { LayerContext } from "../../gate/types.ts";
import { findingOf } from "./judge.ts";
/** A context with no files: every entry here has no `file`, so no path is read. */
const context: LayerContext = {
  cwd: "/tmp",
  config: cfg(),
  base: "origin/main",
  enforce: "hard",
  env: {},
  exec: () => Promise.resolve({ code: 0, stdout: "", stderr: "" }),
  outDir: "/tmp/out",
  artifacts: new Map(),
  onCleanup: () => undefined,
};
const entry = {
  route: "/",
  selector: "div#host",
  rule: "frame-tested",
  impact: "serious",
  help: "frame-tested help",
};
describe("the axe finding", () => {
  it("says no law maps a rule axe shipped, with the rule and the selector", () => {
    const finding = findingOf(context, "dist", entry, "fail");
    expect(finding.message).toBe("axe frame-tested at div#host (no law maps this rule)");
    expect(finding).not.toHaveProperty("law");
    expect(finding.rule).toBe("axe:frame-tested");
  });
  it("carries the law a mapped rule names", () => {
    const finding = findingOf(
      context,
      "dist",
      { ...entry, rule: "image-alt", law: "W-22" },
      "fail",
    );
    expect(finding.law).toBe("W-22");
    expect(finding.message).toBe("axe image-alt at div#host");
  });
  it("carries the file when the entry has one", () => {
    const finding = findingOf(
      context,
      "dist",
      { ...entry, rule: "image-alt", law: "W-22", file: "index.html" },
      "fail",
    );
    expect(finding.file).toBe("dist/index.html");
  });
});
