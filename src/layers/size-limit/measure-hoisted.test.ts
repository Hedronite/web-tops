import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import type { LayerContext } from "../../gate/types.ts";
import { cfg } from "../../gate/testkit.ts";
import { measureExports } from "./measure.ts";

const made: string[] = [];

afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-size-limit-hoisted-"));
  made.push(dir);
  return dir;
}

function put(dir: string, path: string, text: string): void {
  const target = join(dir, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
}

function contextFor(cwd: string, exec: LayerContext["exec"]): LayerContext {
  return {
    cwd,
    config: cfg(),
    base: "origin/main",
    enforce: "hard",
    env: {},
    exec,
    outDir: join(cwd, ".web-tops", "out"),
    artifacts: new Map(),
  };
}

describe("size-limit resolves hoisted tool entry URLs from a member", () => {
  it("imports size-limit and its file plugin from the root-hoisted packages", async () => {
    const root = tempDir();
    const member = join(root, "packages", "a");
    mkdirSync(member, { recursive: true });
    put(
      root,
      "node_modules/size-limit/package.json",
      JSON.stringify({ name: "size-limit", version: "14.3.0", main: "custom.mjs" }),
    );
    put(root, "node_modules/size-limit/custom.mjs", "export default async () => [];\n");
    put(
      root,
      "node_modules/@size-limit/file/package.json",
      JSON.stringify({ name: "@size-limit/file", version: "14.3.0", main: "index.js" }),
    );
    put(root, "node_modules/@size-limit/file/index.js", "export default [];\n");
    const absolute = join(member, "dist/a.js");
    put(member, "dist/a.js", "export const a = 1;\n");
    let script = "";
    const result = await measureExports(
      contextFor(member, (_command, args) => {
        script = readFileSync(String(args[0]), "utf8");
        return Promise.resolve({
          code: 0,
          stdout: JSON.stringify({ results: [{ key: ".", file: "dist/a.js", size: 10 }] }),
          stderr: "",
        });
      }),
      [{ key: ".", file: "dist/a.js", absPath: absolute }],
    );
    expect(result).toEqual({ ok: true, entries: [{ key: ".", file: "dist/a.js", size: 10 }] });
    const sizeUrl = pathToFileURL(
      realpathSync(join(root, "node_modules/size-limit/custom.mjs")),
    ).href;
    const fileUrl = pathToFileURL(
      realpathSync(join(root, "node_modules/@size-limit/file/index.js")),
    ).href;
    expect(script).toContain(`import sizeLimit from ${JSON.stringify(sizeUrl)};`);
    expect(script).toContain(`import filePlugin from ${JSON.stringify(fileUrl)};`);
  });

  it("reports the existing missing-tool reason when the hoisted packages are absent", async () => {
    const result = await measureExports(
      contextFor(tempDir(), () => Promise.reject(new Error("nothing may start"))),
      [],
    );
    expect(result).toEqual({
      ok: false,
      reason: "size-limit or @size-limit/file is not installed in node_modules",
    });
  });
});
