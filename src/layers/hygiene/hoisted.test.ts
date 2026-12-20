import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { moduleSpecifier, moduleSpecifiers, resolveTool } from "./tooling.ts";

const made: string[] = [];

afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-tooling-hoisted-"));
  made.push(dir);
  return dir;
}

function put(dir: string, path: string, text: string): void {
  const target = join(dir, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
}

const real = (path: string): string => realpathSync(path);

describe("tooling resolves root-hoisted tools and module specifiers", () => {
  it("resolves a package bin and entry from a member without local node_modules", () => {
    const root = tempDir();
    const member = join(root, "packages", "a");
    mkdirSync(member, { recursive: true });
    put(
      root,
      "node_modules/demo/package.json",
      JSON.stringify({
        name: "demo",
        version: "1.0.0",
        bin: { demo: "bin/demo.js" },
        main: "index.js",
      }),
    );
    put(root, "node_modules/demo/bin/demo.js", "");
    put(root, "node_modules/demo/index.js", "export {};\n");
    expect(resolveTool(member, { package: "demo", bin: "demo" })).toBe(
      real(join(root, "node_modules/demo/bin/demo.js")),
    );
    expect(moduleSpecifier(member, "demo")).toBe(real(join(root, "node_modules/demo/index.js")));
    expect(moduleSpecifiers(member, { demo: "demo", missing: "gone" })).toEqual({
      demo: real(join(root, "node_modules/demo/index.js")),
      missing: "gone",
    });
  });

  it("keeps the bare package name for a local package with no resolvable entry", () => {
    const dir = tempDir();
    const member = join(dir, "packages", "a");
    mkdirSync(member, { recursive: true });
    put(member, "node_modules/no-entry/package.json", JSON.stringify({ name: "no-entry" }));
    expect(moduleSpecifier(member, "no-entry")).toBe("no-entry");
  });

  it("keeps the bare package name for a local install and returns undefined when a bin is absent", () => {
    const dir = tempDir();
    const member = join(dir, "packages", "a");
    mkdirSync(member, { recursive: true });
    put(
      member,
      "node_modules/local/package.json",
      JSON.stringify({ name: "local", main: "index.js" }),
    );
    put(member, "node_modules/local/index.js", "export {};\n");
    expect(moduleSpecifier(member, "local")).toBe("local");
    expect(resolveTool(member, { package: "local", bin: "local" })).toBeUndefined();
    expect(moduleSpecifiers(member, { missing: "missing" })).toEqual({ missing: "missing" });
  });
});
