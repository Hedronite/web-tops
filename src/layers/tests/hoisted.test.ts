import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { realExec } from "../../gate/exec.ts";
import { REAL_TOOL_TIMEOUT } from "../../gate/test-support-timeouts.ts";
import { cfg } from "../../gate/testkit.ts";
import type { LayerContext } from "../../gate/types.ts";
import { coverageProviderArgs, testsLayer, writeKitConfig } from "./index.ts";
import { vitestNodeUrl } from "./shard-config.ts";

const KIT = resolve(import.meta.dirname, "../../..");
const CACHE_ENTRIES = new Set([".vitest-cache", ".vitest-cache-kit", ".vite", ".vite-temp"]);
const made: string[] = [];

afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-tests-hoisted-"));
  made.push(dir);
  return dir;
}

function put(dir: string, path: string, text: string): void {
  const target = join(dir, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
}

function linkKits(root: string, skip: ReadonlySet<string> = new Set()): void {
  const kit = join(KIT, "node_modules");
  mkdirSync(join(root, "node_modules"), { recursive: true });
  for (const entry of readdirSync(kit).filter((name) => !CACHE_ENTRIES.has(name))) {
    if (skip.has(entry)) continue;
    symlinkSync(join(kit, entry), join(root, "node_modules", entry));
  }
}

function hoisted(skip?: ReadonlySet<string>): { root: string; member: string } {
  const root = tempDir();
  const member = join(root, "packages", "a");
  mkdirSync(member, { recursive: true });
  linkKits(root, skip);
  put(member, "package.json", JSON.stringify({ name: "member", type: "module" }));
  put(member, "src/a.ts", "export const add = (a: number, b: number): number => a + b;\n");
  put(
    member,
    "src/a.test.ts",
    'import { expect, it } from "vitest";\nimport { add } from "./a.ts";\nit("adds", () => { expect(add(1, 2)).toBe(3); });\n',
  );
  return { root, member };
}

function contextFor(cwd: string, exec: LayerContext["exec"] = realExec): LayerContext {
  return {
    cwd,
    config: cfg({ tests: { shuffle: true }, coverage: { linesFloor: 85, exclude: [] } }),
    base: "origin/main",
    enforce: "hard",
    env: process.env,
    exec,
    outDir: join(cwd, ".web-tops", "out"),
    artifacts: new Map(),
  };
}

describe("Vitest and v8 coverage resolve root-hoisted packages from a member", () => {
  it(
    "runs a real hoisted test suite and writes LCOV and JSON from a member with no node_modules",
    async () => {
      const { member } = hoisted();
      expect(existsSync(join(member, "node_modules"))).toBe(false);
      const result = await testsLayer.run(contextFor(member));
      expect(result.verdict).toBe("pass");
      const created = existsSync(join(member, "node_modules"))
        ? readdirSync(join(member, "node_modules"))
        : [];
      expect(created).not.toContain("vitest");
      expect(created).not.toContain("@vitest");
      const lcov = readFileSync(result.artifacts["lcov"] ?? "", "utf8");
      expect(lcov).toContain("SF:src/a.ts");
      expect(readFileSync(result.artifacts["coverage-json"] ?? "", "utf8")).toContain("src/a.ts");
    },
    REAL_TOOL_TIMEOUT,
  );

  it("fails closed when @vitest/coverage-v8 is absent even though vitest is hoisted", async () => {
    const { member } = hoisted(new Set(["@vitest", "@vitest/coverage-v8"]));
    const calls: string[] = [];
    const result = await testsLayer.run(
      contextFor(member, (command) => {
        calls.push(command);
        return Promise.reject(new Error("nothing may be started"));
      }),
    );
    expect(calls).toEqual([]);
    expect(result.findings).toEqual([
      expect.objectContaining({
        rule: "tool-missing",
        message: "@vitest/coverage-v8 is not installed in node_modules",
      }),
    ]);
  });

  it("selects custom provider arguments for hoisted coverage and falls back to v8 when absent", () => {
    const root = tempDir();
    const member = join(root, "packages", "a");
    mkdirSync(member, { recursive: true });
    put(
      root,
      "node_modules/@vitest/coverage-v8/package.json",
      JSON.stringify({ name: "@vitest/coverage-v8", version: "5.1.0", main: "dist/index.js" }),
    );
    put(root, "node_modules/@vitest/coverage-v8/dist/index.js", "export default {};\n");
    expect(coverageProviderArgs(member)).toEqual([
      "--coverage.provider=custom",
      `--coverage.customProviderModule=${realpathSync(join(root, "node_modules/@vitest/coverage-v8/dist/index.js"))}`,
    ]);
    expect(coverageProviderArgs(tempDir())).toEqual(["--coverage.provider=v8"]);
  });
});

describe("the kit config and shard config resolve hoisted vitest/vite", () => {
  it("falls back to bare vite when vitest or vite cannot be resolved", () => {
    const missing = tempDir();
    put(missing, "vitest.config.ts", "export default {};\n");
    const out = join(missing, "out");
    mkdirSync(out, { recursive: true });
    expect(writeKitConfig(missing, out)).toBe(join(out, "vitest.config.mjs"));
    expect(readFileSync(join(out, "vitest.config.mjs"), "utf8")).toContain(
      'const viteUrl = "vite";',
    );

    const noVite = tempDir();
    put(noVite, "vitest.config.ts", "export default {};\n");
    put(noVite, "node_modules/vitest/package.json", JSON.stringify({ name: "vitest" }));
    const out2 = join(noVite, "out");
    mkdirSync(out2, { recursive: true });
    writeKitConfig(noVite, out2);
    expect(readFileSync(join(out2, "vitest.config.mjs"), "utf8")).toContain(
      'const viteUrl = "vite";',
    );
  });

  it("resolves hoisted and missing vitest/node URLs", () => {
    const { member, root } = hoisted();
    const expected = createRequire(
      realpathSync(join(root, "node_modules/vitest/package.json")),
    ).resolve("vitest/node");
    expect(vitestNodeUrl(member)).toBe(new URL(`file://${expected}`).href);
    expect(vitestNodeUrl(tempDir())).toBe("vitest/node");

    const bad = tempDir();
    put(bad, "node_modules/vitest/package.json", JSON.stringify({ name: "vitest" }));
    expect(vitestNodeUrl(bad)).toBe("vitest/node");
  });
});
