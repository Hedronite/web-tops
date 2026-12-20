import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { Exec } from "../gate/types.ts";
import { vitestCoverageOfMany } from "./coverage.ts";

const made: string[] = [];
const REPORT = {
  "src/a.ts": {
    fnMap: { 0: { loc: { start: { line: 1 }, end: { line: 3 } } } },
    f: { 0: 1 },
  },
};

afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-cov-hoisted-"));
  made.push(dir);
  return dir;
}

function put(dir: string, path: string, text: string): void {
  const target = join(dir, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
}

function reportDirectory(args: readonly string[]): string | undefined {
  const prefix = "--coverage.reportsDirectory=";
  const flag = args.find((arg) => arg.startsWith(prefix));
  return flag === undefined ? undefined : flag.slice(prefix.length);
}

function stamped(calls: { command: string; args: readonly string[] }[]): Exec {
  return (command, args) => {
    calls.push({ command, args });
    const out = reportDirectory(args);
    if (out !== undefined) {
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, "coverage-final.json"), JSON.stringify(REPORT));
    }
    return Promise.resolve({ code: 0, stdout: "", stderr: "" });
  };
}

function expectHoistedCall(
  calls: readonly { command: string; args: readonly string[] }[],
  root: string,
): void {
  expect(calls).toHaveLength(1);
  const first = calls[0];
  expect(first?.command).toBe(realpathSync(join(root, "node_modules/.bin/vitest")));
  expect(first?.args).toContain("--coverage.provider=custom");
  expect(first?.args).toContain(
    `--coverage.customProviderModule=${realpathSync(join(root, "node_modules/@vitest/coverage-v8/dist/index.js"))}`,
  );
}

describe("diff coverage resolves hoisted vitest and provider from a member", () => {
  it("runs the root-hoisted .bin/vitest with the resolved coverage provider entry", async () => {
    const root = tempDir();
    const member = join(root, "packages", "a");
    mkdirSync(member, { recursive: true });
    put(root, "node_modules/.bin/vitest", "#!/bin/sh\n");
    put(
      root,
      "node_modules/@vitest/coverage-v8/package.json",
      JSON.stringify({ name: "@vitest/coverage-v8", main: "dist/index.js" }),
    );
    put(root, "node_modules/@vitest/coverage-v8/dist/index.js", "export default {};\n");
    const calls: { command: string; args: readonly string[] }[] = [];
    const map = await vitestCoverageOfMany(["src/a.test.ts"], {
      cwd: member,
      exec: stamped(calls),
    });
    expect(map?.get("src/a.ts")).toEqual([{ start: 1, end: 3, hits: 1 }]);
    expectHoistedCall(calls, root);
  });

  it("reads coverage for a root that disappears during the run", async () => {
    const projectDir = tempDir();
    put(projectDir, "node_modules/.bin/vitest", "#!/bin/sh\n");
    const report = {
      [join(projectDir, "src/a.ts")]: {
        fnMap: { 0: { loc: { start: { line: 1 }, end: { line: 3 } } } },
        f: { 0: 1 },
      },
    };
    const exec: Exec = (_command, args) => {
      const out = reportDirectory(args);
      if (out !== undefined) {
        mkdirSync(out, { recursive: true });
        writeFileSync(join(out, "coverage-final.json"), JSON.stringify(report));
      }
      rmSync(projectDir, { recursive: true, force: true });
      return Promise.resolve({ code: 0, stdout: "", stderr: "" });
    };
    const map = await vitestCoverageOfMany(["src/a.test.ts"], { cwd: projectDir, exec });
    expect(map?.get("src/a.ts")).toEqual([{ start: 1, end: 3, hits: 1 }]);
  });

  it("returns undefined without starting a process when no vitest bin resolves", async () => {
    const calls: string[] = [];
    const map = await vitestCoverageOfMany(["src/a.test.ts"], {
      cwd: tempDir(),
      exec: (command) => {
        calls.push(command);
        return Promise.reject(new Error("nothing may start"));
      },
    });
    expect(map).toBeUndefined();
    expect(calls).toEqual([]);
  });
});
