import { realpathSync, rmSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { madeDirs, put, tempDir } from "../init/test-support.ts";
import { describeRun } from "./run-info.ts";
import type { Exec, ExecResult } from "./types.ts";

afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

const REPO = realpathSync(resolve(import.meta.dirname, "../.."));
const SHA = "0123456789abcdef0123456789abcdef01234567";

function ok(stdout: string): ExecResult {
  return { code: 0, stdout, stderr: "" };
}

const ANSWERS: Readonly<Record<string, ExecResult>> = {
  "git rev-parse HEAD": ok(`${SHA}\n`),
  "git rev-parse --show-prefix": ok("packages/a/\n"),
  "bun --version": ok("1.4.4\n"),
  "node --version": ok("v24.22.3\n"),
};

const answering: Exec = (command, args) => {
  const result = ANSWERS[[command, ...args].join(" ")];
  return result === undefined
    ? Promise.reject(new Error(`unexpected ${command}`))
    : Promise.resolve(result);
};

describe("describeRun resolves tool versions from hoisted node_modules", () => {
  it("puts its temporary workspace outside the kit checkout", () => {
    const dir = realpathSync(tempDir());
    expect(dir.startsWith(`${REPO}${sep}`)).toBe(false);
  });

  it("reports the root-hoisted tool version for a nested member and omits a missing tool", async () => {
    const root = tempDir();
    const member = join(root, "packages", "a");
    put(root, "node_modules/eslint/package.json", JSON.stringify({ version: "9.39.5" }));
    put(root, "packages/a/.keep", "");
    const description = await describeRun({
      cwd: member,
      env: {},
      exec: answering,
      used: ["eslint", "missing"],
    });
    expect(description.root).toBe("packages/a");
    expect(description.tools).toEqual({ eslint: "9.39.5" });
  });

  it("fails closed when a malformed nearest package shadows the root", async () => {
    const root = tempDir();
    const member = join(root, "packages", "a");
    put(root, "node_modules/eslint/package.json", JSON.stringify({ version: "9.39.5" }));
    put(member, "node_modules/eslint/package.json", "{ nope");
    const description = await describeRun({
      cwd: member,
      env: {},
      exec: answering,
      used: ["eslint"],
    });
    expect(description.tools).toEqual({});
  });
});
