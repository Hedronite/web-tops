import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cfg } from "../../gate/testkit.ts";
import type { LayerContext } from "../../gate/types.ts";
import { driverRequest } from "./request.ts";
import { missingTool } from "./run.ts";
import type { SettleSettings } from "./types.ts";

const made: string[] = [];

afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-render-hoisted-"));
  made.push(dir);
  return dir;
}

function put(dir: string, path: string, text: string): void {
  const target = join(dir, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
}

function hoisted(): { root: string; member: string; entry: string } {
  const root = tempDir();
  const member = join(root, "packages", "a");
  mkdirSync(member, { recursive: true });
  put(
    root,
    "node_modules/@playwright/test/package.json",
    JSON.stringify({ name: "@playwright/test", version: "1.65.1", main: "index.js" }),
  );
  put(root, "node_modules/@playwright/test/index.js", "module.exports = {};\n");
  return {
    root,
    member,
    entry: realpathSync(join(root, "node_modules/@playwright/test/index.js")),
  };
}

const SETTLE: SettleSettings = { quietMs: 1, stableSamples: 1, sampleMs: 1, timeoutMs: 1 };

function contextFor(cwd: string): LayerContext {
  return {
    cwd,
    config: cfg({ class: "web-app" }),
    base: "origin/main",
    enforce: "hard",
    env: {},
    exec: () => Promise.reject(new Error("the request builds no run")),
    outDir: join(cwd, ".web-tops", "out"),
    artifacts: new Map(),
  };
}

describe("render driver resolves root-hoisted Playwright", () => {
  it("writes the resolved hoisted entry into the request from a member with no local node_modules", () => {
    const { member, entry } = hoisted();
    expect(missingTool(member)).toBeUndefined();
    const request = driverRequest(contextFor(member), "http://127.0.0.1", [], SETTLE, "r.json");
    expect(request.tools).toEqual({ playwright: entry });
  });

  it("reports @playwright/test missing when it is absent from member and ancestors", () => {
    const member = join(tempDir(), "packages", "a");
    mkdirSync(member, { recursive: true });
    expect(missingTool(member)).toBe("@playwright/test");
  });
});
