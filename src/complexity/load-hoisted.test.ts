import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ComplexityError, loadTypeScript } from "./index.ts";

const KIT = resolve(import.meta.dirname, "../..");
const made: string[] = [];

afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-load-hoisted-"));
  made.push(dir);
  return dir;
}

function put(dir: string, path: string, text: string): void {
  const target = join(dir, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
}

describe("loadTypeScript resolves hoisted TypeScript and fails closed", () => {
  it("loads root-hoisted TypeScript from a nested member", () => {
    const root = tempDir();
    const member = join(root, "packages", "a");
    mkdirSync(member, { recursive: true });
    mkdirSync(join(root, "node_modules"), { recursive: true });
    symlinkSync(join(KIT, "node_modules", "typescript"), join(root, "node_modules", "typescript"));
    expect(typeof loadTypeScript(member).createSourceFile).toBe("function");
  });

  it("does not fall through a malformed nearest copy to the root", () => {
    const root = tempDir();
    const member = join(root, "packages", "a");
    mkdirSync(member, { recursive: true });
    mkdirSync(join(root, "node_modules"), { recursive: true });
    symlinkSync(join(KIT, "node_modules", "typescript"), join(root, "node_modules", "typescript"));
    put(member, "node_modules/typescript/package.json", "{ nope");
    expect(() => loadTypeScript(member)).toThrow(ComplexityError);
  });

  it("names where it looked when TypeScript is absent from member and ancestors", () => {
    const member = join(tempDir(), "packages", "a");
    mkdirSync(member, { recursive: true });
    expect(() => loadTypeScript(member)).toThrow(/typescript is not installed under/u);
  });
});
