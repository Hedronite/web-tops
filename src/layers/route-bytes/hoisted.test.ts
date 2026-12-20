import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cfg } from "../../gate/testkit.ts";
import type { LayerContext } from "../../gate/types.ts";
import { routeBytesLayer } from "./index.ts";
import { visitRoutes } from "./run.ts";

const made: string[] = [];

afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-route-hoisted-"));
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

function contextFor(cwd: string, exec: LayerContext["exec"]): LayerContext {
  return {
    cwd,
    config: cfg({ class: "web-app" }),
    base: "origin/main",
    enforce: "hard",
    env: {},
    exec,
    outDir: join(cwd, ".web-tops", "out"),
    artifacts: new Map(),
  };
}

function inventoryOf(member: string): string {
  const dist = join(member, "dist");
  put(member, "dist/index.html", "<!doctype html><html><body>ok</body></html>");
  const path = join(member, "inventory.json");
  writeFileSync(
    path,
    JSON.stringify({
      version: 1,
      distDir: dist,
      pages: [{ route: "/", file: "index.html", bytes: 48 }],
      files: ["index.html"],
    }),
  );
  return path;
}

describe("route-bytes resolves root-hoisted Playwright", () => {
  it("writes the resolved hoisted entry into the driver request", async () => {
    const { member, entry } = hoisted();
    let request: unknown;
    const result = await visitRoutes(
      contextFor(member, (_command, args) => {
        request = JSON.parse(readFileSync(String(args[1]), "utf8"));
        return Promise.resolve({
          code: 0,
          stdout: JSON.stringify([{ status: 200, html: "<html></html>", scripts: [], failed: [] }]),
          stderr: "",
        });
      }),
      "http://127.0.0.1",
      ["/"],
    );
    expect(result.ok).toBe(true);
    expect(request).toMatchObject({ tool: entry });
  });

  it("fails closed with tool-missing when no ancestor installs Playwright", async () => {
    const member = join(tempDir(), "packages", "a");
    mkdirSync(member, { recursive: true });
    const inventory = inventoryOf(member);
    const context = {
      ...contextFor(member, () => Promise.reject(new Error("nothing may start"))),
      config: cfg({ class: "web-app", routes: ["/"] }),
      artifacts: new Map([["inventory", inventory]]),
    };
    const result = await routeBytesLayer().run(context);
    expect(result.findings).toEqual([
      expect.objectContaining({
        rule: "tool-missing",
        message: "@playwright/test is not installed in node_modules",
      }),
    ]);
    expect(existsSync(join(member, ".web-tops", "out", "route-bytes", "request.json"))).toBe(false);
  });
});
