import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cfg } from "../../gate/testkit.ts";
import type { LayerContext } from "../../gate/types.ts";
import { passes } from "./passes.ts";
import { validatePages } from "./run.ts";

const made: string[] = [];

afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-html-hoisted-"));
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
    "node_modules/html-validate/package.json",
    JSON.stringify({
      name: "html-validate",
      version: "11.21.1",
      main: "dist/cjs/index.js",
      bin: { "html-validate": "bin/html-validate.js" },
    }),
  );
  put(root, "node_modules/html-validate/bin/html-validate.js", "");
  put(root, "node_modules/html-validate/dist/cjs/index.js", "module.exports = {};\n");
  return {
    root,
    member,
    entry: realpathSync(join(root, "node_modules/html-validate/dist/cjs/index.js")),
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

describe("html validator resolves root-hoisted html-validate", () => {
  it("writes the resolved entry into the request and accepts the driver answer", async () => {
    const { member, entry } = hoisted();
    const distDir = join(member, "dist");
    put(member, "dist/index.html", "<!doctype html><html><body>ok</body></html>");
    let request: unknown;
    const answers = Array.from({ length: passes().length }, () => ({
      law: "W-20",
      file: "index.html",
      messages: [],
    }));
    const result = await validatePages(
      contextFor(member, (_command, args) => {
        request = JSON.parse(readFileSync(String(args[1]), "utf8"));
        return Promise.resolve({ code: 0, stdout: JSON.stringify(answers), stderr: "" });
      }),
      { distDir, pages: [{ route: "/", file: "index.html", bytes: 48 }], files: ["index.html"] },
    );
    expect(result).toEqual({ ok: true, errors: [] });
    expect(request).toMatchObject({ tool: entry });
  });

  it("fails closed with tool-missing when html-validate is absent from member and ancestors", async () => {
    const member = join(tempDir(), "packages", "a");
    mkdirSync(member, { recursive: true });
    const result = await validatePages(
      contextFor(member, () => Promise.reject(new Error("nothing may start"))),
      { distDir: join(member, "dist"), pages: [], files: [] },
    );
    expect(result).toMatchObject({
      ok: false,
      finding: {
        rule: "tool-missing",
        message: "html-validate is not installed in node_modules",
      },
    });
  });
});
