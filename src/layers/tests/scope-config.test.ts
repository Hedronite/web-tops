import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { configDefaults } from "vitest/config";
import { noExec } from "../../gate/testkit.ts";
import { contextFor, realProject, type Project } from "./testkit.ts";
import { vitestArgs, writeKitConfig } from "./index.ts";
import { writeShardConfig } from "./shard-config.ts";

const projects: Project[] = [];
const scratch: string[] = [];
afterEach(() => {
  for (const item of projects.splice(0)) item.project.cleanup();
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-scope-config-"));
  scratch.push(dir);
  return dir;
}

function real(files: Record<string, string> = {}): Project {
  const item = realProject(files);
  projects.push(item);
  return item;
}

function evalTest(path: string, cwd: string): Record<string, unknown> {
  const script = [
    `const { default: load } = await import(${JSON.stringify(pathToFileURL(path).href)});`,
    'const value = typeof load === "function" ? await load({ command: "serve", mode: "test" }) : load;',
    "console.log(JSON.stringify(value.test));",
  ].join("\n");
  const run = spawnSync("node", ["--input-type=module", "-e", script], {
    cwd,
    encoding: "utf8",
    env: process.env,
  });
  expect(run.stderr, run.stderr).toBe("");
  expect(run.status, run.stderr).toBe(0);
  const parsed: unknown = JSON.parse(run.stdout);
  if (!isRecord(parsed)) throw new Error("config test is not an object");
  return parsed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function testDir(item: Project): string {
  const directory = join(item.outDir, "tests");
  mkdirSync(directory, { recursive: true });
  return directory;
}

describe("configured test scope in the gate's Vitest config", () => {
  it("injects include and merges configured excludes onto Vitest defaults with no project config", () => {
    const item = real();
    const directory = testDir(item);
    const path = writeKitConfig(item.project.dir, directory, {
      include: ["test/**/*.ts"],
      exclude: ["src/**/*.spec.ts"],
    });
    const test = evalTest(path, item.project.dir);
    expect(test["include"]).toEqual(["test/**/*.ts"]);
    const excluded = test["exclude"];
    expect(Array.isArray(excluded)).toBe(true);
    if (!Array.isArray(excluded)) return;
    for (const glob of configDefaults.exclude) expect(excluded).toContain(glob);
    expect(excluded).toContain("src/**/*.spec.ts");
    expect(excluded).not.toContain("undefined");
  });

  it("injects include without an exclude override or config URL when only include is configured", () => {
    const item = real();
    const directory = testDir(item);
    const path = writeKitConfig(item.project.dir, directory, { include: ["test/**/*.ts"] });
    const text = readFileSync(path, "utf8");
    expect(text).toContain('const vitestConfigUrl = "";');
    expect(text.endsWith("\n")).toBe(true);
    const test = evalTest(path, item.project.dir);
    expect(test["include"]).toEqual(["test/**/*.ts"]);
    expect(test["exclude"]).toBeUndefined();
  });

  it("merges excludes and resolves vitest/config when only exclude is configured", () => {
    const item = real();
    const directory = testDir(item);
    const path = writeKitConfig(item.project.dir, directory, { exclude: ["src/**/*.spec.ts"] });
    expect(readFileSync(path, "utf8")).toContain('const vitestConfigUrl = "file://');
    const test = evalTest(path, item.project.dir);
    expect(test["include"]).toBeUndefined();
    const excluded = test["exclude"];
    expect(Array.isArray(excluded)).toBe(true);
    if (!Array.isArray(excluded)) return;
    for (const glob of configDefaults.exclude) expect(excluded).toContain(glob);
    expect(excluded).toContain("src/**/*.spec.ts");
    expect(excluded).not.toContain("undefined");
  });

  it("falls back to bare vitest/config when Vitest is absent or its config cannot resolve", () => {
    const absent = scratchDir();
    const out = join(absent, "out");
    mkdirSync(out, { recursive: true });
    const bare = writeKitConfig(absent, out, { exclude: ["src/**/*.spec.ts"] });
    expect(readFileSync(bare, "utf8")).toContain('const vitestConfigUrl = "vitest/config";');
    const broken = scratchDir();
    mkdirSync(join(broken, "node_modules", "vitest"), { recursive: true });
    writeFileSync(
      join(broken, "node_modules", "vitest", "package.json"),
      '{"name":"vitest","version":"1.0.0"}\n',
    );
    const outBroken = join(broken, "out");
    mkdirSync(outBroken, { recursive: true });
    const fallback = writeKitConfig(broken, outBroken, { exclude: ["src/**/*.spec.ts"] });
    expect(readFileSync(fallback, "utf8")).toContain('const vitestConfigUrl = "vitest/config";');
  });

  it("overrides project include and merges project, Vitest default and configured excludes", () => {
    const item = real({
      "vitest.config.mjs":
        'export default { test: { include: ["old/**/*.ts"], exclude: ["project/**"] } };\n',
    });
    const directory = testDir(item);
    const path = writeKitConfig(item.project.dir, directory, {
      include: ["test/**/*.ts"],
      exclude: ["src/**/*.spec.ts"],
    });
    expect(readFileSync(path, "utf8")).toContain('const vitestConfigUrl = "file://');
    const test = evalTest(path, item.project.dir);
    expect(test["include"]).toEqual(["test/**/*.ts"]);
    const excluded = test["exclude"];
    expect(Array.isArray(excluded)).toBe(true);
    if (!Array.isArray(excluded)) return;
    expect(excluded).toContain("project/**");
    expect(excluded).toContain("src/**/*.spec.ts");
    expect(excluded).not.toContain("undefined");
    for (const glob of configDefaults.exclude) expect(excluded).toContain(glob);
  });

  it("preserves configured test scope through the shard config", () => {
    const item = real();
    const directory = testDir(item);
    const base = writeKitConfig(item.project.dir, directory, {
      include: ["test/**/*.ts"],
      exclude: ["src/**/*.spec.ts"],
    });
    expect(base).toBe(join(directory, "vitest.config.mjs"));
    const list = join(directory, "files.json");
    writeFileSync(list, "[]");
    const shard = writeShardConfig(item.project.dir, directory, list);
    const test = evalTest(shard, item.project.dir);
    expect(test["include"]).toEqual(["test/**/*.ts"]);
    const excluded = test["exclude"];
    expect(Array.isArray(excluded)).toBe(true);
    if (Array.isArray(excluded)) expect(excluded).toContain("src/**/*.spec.ts");
    expect(excluded).not.toContain("undefined");
  });

  it("emits every configured coverage include in vitestArgs", () => {
    const item = real();
    const ctx = contextFor(item, noExec, {
      coverage: { include: ["lib/**/*.ts", "tools/**/*.ts"], exclude: [] },
    });
    const args = vitestArgs(
      ctx,
      7,
      join(item.outDir, "tests", "vitest.json"),
      join(item.outDir, "tests", "vitest.config.mjs"),
    );
    expect(args).toEqual(
      expect.arrayContaining([
        "--coverage.include=lib/**/*.ts",
        "--coverage.include=tools/**/*.ts",
        "--sequence.shuffle",
        "--sequence.seed",
        "7",
      ]),
    );
    expect(args.some((arg) => arg === "--coverage.include=src/**/*.{ts,tsx}")).toBe(false);
  });
});
