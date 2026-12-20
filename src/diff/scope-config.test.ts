import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Exec } from "../gate/types.ts";
import { vitestCoverageOfMany } from "./coverage.ts";
import { diffScope, runOf } from "./scope.ts";
import { cleanRepos, commit, git, makeRepo, write } from "./test-support.ts";

afterEach(cleanRepos);

const A = ["export function one(a: number): number {", "  return a + 1;", "}", ""].join("\n");

const TEST = 'import { one } from "../lib/a.ts";\nvoid one;\n';

describe("configured diff scope", () => {
  it("filters changed source by coverage include", async () => {
    const dir = makeRepo({ "lib/a.ts": A, "src/b.ts": A });
    git(dir, "switch", "-q", "-c", "feature");
    write(dir, {
      "lib/a.ts": A.replace("a + 1", "a + 2"),
      "src/b.ts": A.replace("a + 1", "a + 2"),
    });
    commit(dir, "change both");
    const result = await diffScope({
      copyToken: () => "tok",
      cwd: dir,
      base: "main",
      include: ["none/**/*.ts", "lib/**/*.ts"],
      coverageOf: () => Promise.resolve(new Map()),
    });
    expect(result.outcome).toBe("scope");
    if (result.outcome !== "scope") return;
    expect(result.scope.mutate).toEqual(["lib/a.ts:2-2"]);
    expect(result.scope.changedFunctions.map((entry) => entry.key)).toEqual(["lib/a.ts::one"]);
  });

  it("filters changed tests by test include and exclude, and runs only included tests", async () => {
    const dir = makeRepo({ "src/a.ts": A });
    git(dir, "switch", "-q", "-c", "feature");
    write(dir, { "test/check.ts": TEST, "test/skip.spec.ts": TEST });
    commit(dir, "add tests");
    const asked: string[] = [];
    const result = await diffScope({
      copyToken: () => "tok",
      cwd: dir,
      base: "main",
      testInclude: ["nope/**/*.ts", "test/**/*.ts"],
      testExclude: ["nope/**/*.spec.ts", "test/**/*.spec.ts"],
      coverageOf: (file) => {
        asked.push(file);
        return Promise.resolve(new Map());
      },
    });
    expect(result.outcome).toBe("vacuous");
    expect(asked).toEqual(["test/check.ts"]);
    if (result.outcome === "fail") return;
    expect(result.scope.testFiles).toEqual(["test/check.ts"]);
    expect(result.scope.mutate).toEqual([]);
  });

  it("does not treat a non-script file matched by testInclude as a test", async () => {
    const dir = makeRepo({ "src/a.ts": A });
    git(dir, "switch", "-q", "-c", "feature");
    write(dir, { "test/notes.txt": "not a script\n" });
    commit(dir, "add txt");
    const result = await diffScope({
      copyToken: () => "tok",
      cwd: dir,
      base: "main",
      testInclude: ["test/**/*.txt"],
      coverageOf: () => Promise.resolve(new Map()),
    });
    expect(result.outcome).toBe("vacuous");
    if (result.outcome === "fail") return;
    expect(result.scope.testFiles).toEqual([]);
  });

  it("builds the diff coverage run options with every configured field", () => {
    const exec: Exec = () => Promise.resolve({ code: 0, stdout: "", stderr: "" });
    const full = {
      cwd: "/p",
      base: "main",
      exec,
      include: ["lib/**/*.ts"],
      testInclude: ["test/**/*.ts"],
      testExclude: ["test/skip.spec.ts"],
    };
    expect(runOf(full, exec)).toStrictEqual({
      cwd: "/p",
      exec,
      exclude: [],
      include: ["lib/**/*.ts"],
      testInclude: ["test/**/*.ts"],
      testExclude: ["test/skip.spec.ts"],
    });
    expect(runOf({ cwd: "/p", base: "main", exec }, exec)).toStrictEqual({
      cwd: "/p",
      exec,
      exclude: [],
      include: undefined,
      testInclude: undefined,
      testExclude: undefined,
    });
  });

  it("excludes an intrinsic test file with testExclude even when coverage include matches it", async () => {
    const dir = makeRepo({ "src/a.ts": A });
    git(dir, "switch", "-q", "-c", "feature");
    write(dir, { "src/old.spec.ts": TEST });
    commit(dir, "add excluded spec");
    const asked: string[] = [];
    const result = await diffScope({
      copyToken: () => "tok",
      cwd: dir,
      base: "main",
      testExclude: ["src/**/*.spec.ts"],
      coverageOf: (file) => {
        asked.push(file);
        return Promise.resolve(new Map());
      },
    });
    expect(asked).toEqual([]);
    if (result.outcome === "fail") return;
    expect(result.scope.testFiles).toEqual([]);
    expect(result.scope.mutate).toEqual([]);
  });
});

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function coverageRun(options: {
  readonly testInclude?: readonly string[];
  readonly testExclude?: readonly string[];
}): Promise<{ readonly call: readonly string[]; readonly config: string }> {
  const dir = mkdtempSync(join(tmpdir(), "wt-diff-scope-"));
  dirs.push(dir);
  mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true });
  writeFileSync(join(dir, "node_modules", ".bin", "vitest"), "#!/bin/sh\n");
  let call: readonly string[] = [];
  let config = "";
  const exec: Exec = (command, args) => {
    call = [command, ...args];
    const flag = args.find((arg) => arg.startsWith("--config="));
    if (flag !== undefined) config = readFileSync(flag.slice("--config=".length), "utf8");
    return Promise.resolve({ code: 1, stdout: "", stderr: "" });
  };
  await vitestCoverageOfMany(["test/check.ts"], {
    cwd: dir,
    exec,
    include: ["lib/**/*.ts", "tools/**/*.ts"],
    exclude: ["gen/**"],
    ...options,
  });
  return { call, config };
}

describe("configured diff coverage run", () => {
  it("passes configured coverage includes and both test config fields to Vitest", async () => {
    const { call, config } = await coverageRun({
      testInclude: ["test/**/*.ts"],
      testExclude: ["src/**/*.spec.ts"],
    });
    expect(call).toEqual(
      expect.arrayContaining([
        "--coverage.include=lib/**/*.ts",
        "--coverage.include=tools/**/*.ts",
        "--coverage.exclude=gen/**",
        "test/check.ts",
      ]),
    );
    expect(config).toContain('const scopeInclude = ["test/**/*.ts"];');
    expect(config).toContain('const scopeExclude = ["src/**/*.spec.ts"];');
  });

  it("injects only test include when test exclude is unset", async () => {
    const { config } = await coverageRun({ testInclude: ["test/**/*.ts"] });
    expect(config).toContain('const scopeInclude = ["test/**/*.ts"];');
    expect(config).toContain("const scopeExclude = null;");
  });

  it("injects only test exclude when test include is unset", async () => {
    const { config } = await coverageRun({ testExclude: ["src/**/*.spec.ts"] });
    expect(config).toContain("const scopeInclude = null;");
    expect(config).toContain('const scopeExclude = ["src/**/*.spec.ts"];');
  });
});
