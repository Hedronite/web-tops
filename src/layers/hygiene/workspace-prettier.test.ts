import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PROTOCOL } from "../../config/protocol.ts";
import { cfg } from "../../gate/testkit.ts";
import { derivedConfig } from "../../workspace/member-run.ts";
import type { WorkspaceMember } from "../../workspace/types.ts";
import { prettierArgs } from "./lint.ts";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function makeMember(dir: string): WorkspaceMember {
  return {
    root: "packages/a",
    dir,
    real: dir,
    package: "pkg-a",
    config: {
      protocol: PROTOCOL,
      version: "1.0.0",
      package: "pkg-a",
      class: "ts-library",
      enforce: "hard",
      baseline: ".web-tops/baseline.json",
      report: { path: ".web-tops/report.json" },
    },
    gateConfig: cfg(),
    reportPath: join(dir, ".web-tops", "report.json"),
    reportPathRelative: "packages/a/.web-tops/report.json",
  };
}

describe("G2 workspace Prettier --ignore-path inheritance", () => {
  it("inherits the workspace root .prettierignore when the member lacks one", () => {
    const root = makeDir("wt-prettier-root-");
    const member = makeDir("wt-prettier-member-");
    const rootIgnore = join(root, ".prettierignore");
    writeFileSync(rootIgnore, "dist/\n");
    expect(prettierArgs(member, root)).toEqual([
      "--ignore-path",
      rootIgnore,
      "--check",
      ".",
      "!.web-tops/**",
    ]);
  });

  it("lets the member .prettierignore win over the workspace root", () => {
    const root = makeDir("wt-prettier-root-");
    const member = makeDir("wt-prettier-member-");
    writeFileSync(join(root, ".prettierignore"), "dist/\n");
    writeFileSync(join(member, ".prettierignore"), "build/\n");
    expect(prettierArgs(member, root)).toEqual(["--check", ".", "!.web-tops/**"]);
  });

  it("leaves args unchanged when root lacks .prettierignore or standalone", () => {
    const root = makeDir("wt-prettier-root-");
    const member = makeDir("wt-prettier-member-");
    expect(prettierArgs(member, root)).toEqual(["--check", ".", "!.web-tops/**"]);
    expect(prettierArgs(member)).toEqual(["--check", ".", "!.web-tops/**"]);
  });

  it("threads workspaceRootDir onto derivedConfig hygiene settings only when provided", () => {
    const member = makeMember(makeDir("wt-prettier-member-"));
    expect(derivedConfig(member, "/tmp/ws").hygiene.workspaceRootDir).toBe("/tmp/ws");
    expect(derivedConfig(member).hygiene.workspaceRootDir).toBeUndefined();
  });
});
