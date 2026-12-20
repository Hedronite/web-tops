import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cfg } from "../../gate/testkit.ts";
import type { LayerContext } from "../../gate/types.ts";
import { missingTool, visitPages } from "./run.ts";

const made: string[] = [];

afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-axe-hoisted-"));
  made.push(dir);
  return dir;
}

function put(dir: string, path: string, text: string): void {
  const target = join(dir, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
}

function hoisted(): { root: string; member: string; playwright: string; axe: string } {
  const root = tempDir();
  const member = join(root, "packages", "a");
  mkdirSync(member, { recursive: true });
  put(
    root,
    "node_modules/@playwright/test/package.json",
    JSON.stringify({ name: "@playwright/test", version: "1.65.1", main: "index.js" }),
  );
  put(root, "node_modules/@playwright/test/index.js", "module.exports = {};\n");
  put(
    root,
    "node_modules/@axe-core/playwright/package.json",
    JSON.stringify({ name: "@axe-core/playwright", version: "4.14.0", main: "dist/index.js" }),
  );
  put(root, "node_modules/@axe-core/playwright/dist/index.js", "module.exports = {};\n");
  return {
    root,
    member,
    playwright: realpathSync(join(root, "node_modules/@playwright/test/index.js")),
    axe: realpathSync(join(root, "node_modules/@axe-core/playwright/dist/index.js")),
  };
}

function contextFor(cwd: string, exec: LayerContext["exec"]): LayerContext {
  return {
    cwd,
    config: cfg({ class: "astro-site" }),
    base: "origin/main",
    enforce: "hard",
    env: {},
    exec,
    outDir: join(cwd, ".web-tops", "out"),
    artifacts: new Map(),
  };
}

describe("axe driver resolves root-hoisted Playwright and axe", () => {
  it("writes resolved entries into the request and reports no missing tools", async () => {
    const { member, playwright, axe } = hoisted();
    expect(missingTool(member)).toBeUndefined();
    let request: unknown;
    const result = await visitPages(
      contextFor(member, (_command, args) => {
        request = JSON.parse(readFileSync(String(args[1]), "utf8"));
        return Promise.resolve({
          code: 0,
          stdout: JSON.stringify([{ status: 200, violations: [], incomplete: [] }]),
          stderr: "",
        });
      }),
      "http://127.0.0.1",
      [{ route: "/" }],
    );
    expect(result).toEqual({ ok: true, violations: [], incomplete: [] });
    expect(request).toMatchObject({ tools: { playwright, axe } });
  });

  it("reports the first missing tool when no ancestor installs it", () => {
    const member = join(tempDir(), "packages", "a");
    mkdirSync(member, { recursive: true });
    expect(missingTool(member)).toBe("@playwright/test");
  });
});
